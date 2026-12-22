// Spleeter 4-stem inference. The browser loads the adjacent payloads lazily
// as classic scripts so local file:// installations also work offline.
async function loadPayload(name){
  const script=document.createElement('script');
  script.src='isolation/'+name+'.js';
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Timed out loading '+name)),45000);
      script.onload=()=>{clearTimeout(timer);resolve()};
      script.onerror=()=>{clearTimeout(timer);reject(new Error('Missing isolation/'+name+'.js'))};
      document.head.append(script);
    });
    const {bytes,...source}=script.payload;
    let binary;
    if(Uint8Array.fromBase64)binary=Uint8Array.fromBase64(bytes);
    else{
      // Older mobile browsers otherwise allocate an array of millions of strings.
      binary=new Uint8Array(bytes.length/4*3-(bytes.endsWith('==')?2:bytes.endsWith('=')?1:0));
      for(let i=0;i<bytes.length;i+=65536){
        const chunk=atob(bytes.slice(i,i+65536));
        for(let j=0;j<chunk.length;j++)binary[i*3/4+j]=chunk.charCodeAt(j);
      }
    }
    return {...source,binary};
  }finally{
    script.remove();
  }
}

async function startSeparation(job,channels){
  const runtime=await loadPayload('runtime');
  if(job.cancelled)return;
  const pitch=document.querySelector('#pitchEngine').textContent;
  const code=[runtime.js,pitch,makeFFT,pcmWave,separateBass,bassNotes,runModelWorker,'runModelWorker(ort);'].join('\n');
  const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
  const ports=[];
  job.helpers=[];
  try{
    job.worker=new Worker(url);
    // Separate WASM instances allow parallel inference even under file://.
    if(!job.compact&&navigator.hardwareConcurrency>=8&&navigator.deviceMemory>=8&&!navigator.userAgentData?.mobile){
      for(const name of ['drums','vocals','other']){
        const {binary}=await loadPayload(name);
        if(job.cancelled)return;
        const helper=new Worker(url),{port1,port2}=new MessageChannel();
        job.helpers.push(helper);
        helper.onerror=job.fail;
        helper.onmessage=e=>job.fail(new Error(e.data.error));
        helper.postMessage({port:port1,model:binary,wasm:runtime.binary,mjs:runtime.mjs},[port1,binary.buffer]);
        ports.push(port2);
      }
    }
  }finally{URL.revokeObjectURL(url)}
  const worker=job.worker;
  worker.onerror=job.fail;
  worker.onmessage=async({data})=>{
    if(job.cancelled)return;
    try{
      if(data.error)throw new Error(data.error);
      if(data.load){
        const {binary}=await loadPayload(data.load);
        if(!job.cancelled)worker.postMessage({model:binary},[binary.buffer]);
      }else if(data.preview){
        job.preview?.(data.preview);
      }else if(data.bass){
        job.finish(data);
      }else job.progress(data);
    }catch(error){job.fail(error)}
  };
  worker.postMessage({channels,ports,compact:job.compact,wasm:runtime.binary,mjs:runtime.mjs},
    [...ports,runtime.binary.buffer,...channels.map(c=>c.buffer)]);
}

function runModelWorker(ort){
  const names=['bass','drums','vocals','other'],sessions=[];
  let channels,ports,compact;
  async function infer(session,input){
    const x=new ort.Tensor('float32',input,[2,1,512,1024]);
    const {y}=await session.run({x});
    const values=y.data;
    x.dispose();
    y.dispose();
    return values;
  }
  async function estimate(input){
    if(compact){
      // Use the bass network's magnitude and estimate the residual directly
      // from the mixture. This keeps only one inference session in memory.
      const mask=await infer(sessions[0],input);
      for(let i=0;i<mask.length;i++){
        const bass=mask[i],rest=Math.max(0,input[i]-bass);
        mask[i]=bass*bass/(bass*bass+rest*rest+1e-10);
      }
      return mask;
    }
    // Use the energy of all four sources to decide how much of each
    // original complex bin belongs in the bass stem.
    const pending=ports.map(port=>new Promise(resolve=>{
      port.onmessage=e=>resolve(e.data);
      port.postMessage(input);
    }));
    const total=new Float32Array(input.length);
    const bass=new Float32Array(input.length);
    for(let j=0;j<names.length;j++){
      const values=ports.length&&j>0?await pending[j-1]:await infer(sessions[j],input);
      for(let i=0;i<values.length;i++){
        const energy=values[i]*values[i];
        if(j===0)bass[i]=energy;
        total[i]+=energy;
      }
    }
    for(let i=0;i<bass.length;i++){
      bass[i]=(bass[i]+2.5e-11)/(total[i]+1e-10);
    }
    return bass;
  }
  onmessage=async({data})=>{
    try{
      if(data.wasm){
        channels=data.channels;
        ports=data.ports;
        compact=data.compact;
        ort.env.wasm.numThreads=1;
        ort.env.wasm.wasmPaths={
          mjs:URL.createObjectURL(new Blob([data.mjs],{type:'text/javascript'})),
          wasm:URL.createObjectURL(new Blob([data.wasm],{type:'application/wasm'}))
        };
      }
      if(data.model){
        sessions.push(await ort.InferenceSession.create(data.model,{
          executionProviders:['wasm'],enableCpuMemArena:false
        }));
        if(data.port){
          data.port.onmessage=async event=>{
            try{
              const values=await infer(sessions[0],event.data);
              data.port.postMessage(values,[values.buffer]);
            }catch(error){postMessage({error:String(error)})}
          };
          return;
        }
      }
      if(sessions.length<(compact||ports.length?1:names.length)){
        postMessage({load:names[sessions.length]});
        return;
      }
      postMessage(0);
      let notes;
      const result=await separateBass(channels,estimate,(percent,solo,complete)=>{
        notes=bassNotes(solo.buffer,channels.length,notes,complete);
        if(percent<100)postMessage({preview:notes});
        postMessage(percent);
      });
      result.notes=notes;
      postMessage(result,[result.bass,result.backing]);
    }catch(error){postMessage({error:String(error)})}
  };
}

// Reuse the tuner's pitch detector. Keep uncertain attacks and silence blank
// rather than assigning the root of the chord to every bass note.
function bassNotes(wav,width,previous,complete){
  const detector=new PitchDetector(44100),step=1103;
  const samples=new Int16Array(wav,44);
  const length=Math.ceil(samples.length/width/step);
  const keys=previous?.keys||new Uint8Array(length);
  const levels=previous?.levels||new Float32Array(length);
  const window=new Float32Array(step*6);
  // Keep the longer window for stable lows. At transitions a sixteenth
  // note at 120 BPM fits five frames without the next attack.
  const short=window.subarray(0,step*5);
  // Hold a full analysis window back at partial chunk boundaries.
  const limit=complete==null||complete>=samples.length/width?length:Math.max(0,Math.floor(complete/step)-4);
  const first=Math.max(0,(previous?.ready||0)-2);
  for(let i=first;i<limit;i++){
    levels[i]=keys[i]=0;
    const start=(i-2)*step;
    for(let j=0;j<window.length;j++){
      const pos=(start+j)*width;
      const sum=width===1?samples[pos]:samples[pos]+samples[pos+1];
      window[j]=(sum||0)/(32768*width);
      if(j>=2*step&&j<3*step)levels[i]+=window[j]**2;
    }
    if(levels[i]<.01)continue;
    let note=detector.detect(window);
    if(!note||note.confidence<.76||note.rms<.004||note.hz>330)note=detector.detect(short);
    if(!note||note.confidence<.76||note.rms<.004||note.hz>330)continue;
    keys[i]=Math.round(69+12*Math.log2(note.hz/440));
  }
  for(let i=first;i<limit;i++){
    if(keys[i]!==keys[i-1]&&keys[i]!==keys[i+1])keys[i]=0;
  }
  return {keys,step,levels,ready:limit,version:2};
}

async function separateBass(channels,estimate,progress){
  const rate=44100,n=4096,hop=1024,frames=512,bins=1024,context=32;
  const length=channels[0].length,width=channels.length;
  const {re,im,win,rev,transform}=makeFFT(n);
  const solo=pcmWave(length,rate,width),backing=pcmWave(length,rate,width);
  const total=Math.ceil(length/hop)+3;
  const input=new Float32Array(2*frames*bins);
  const tails=channels.map(()=>new Float32Array(n-hop));
  let repaired=0;
  const pcm=v=>Math.round(Math.max(-1,Math.min(1,v))*32767);
  function forward(samples,start){
    im.fill(0);
    for(let i=0;i<n;i++)re[rev[i]]=(samples[start+i]||0)*win[i];
    transform();
  }
  // Context on either side prevents the model treating internal chunk
  // boundaries as song starts. Each output frame is synthesized exactly once.
  for(let first=0;first<total;){
    const offset=Math.max(0,first-context);
    const end=offset+frames>=total?total:offset+frames-context;
    input.fill(0);
    for(let c=0;c<width;c++){
      for(let t=offset;t<Math.min(total,offset+frames);t++){
        forward(channels[c],(t-3)*hop);
        const base=(c*frames+t-offset)*bins;
        for(let k=0;k<bins;k++)input[base+k]=Math.sqrt(re[k]*re[k]+im[k]*im[k]);
      }
    }
    if(width===1)input.copyWithin(frames*bins,0,frames*bins);
    // Some mixes produce non-finite estimates. Reduce the model input
    // only on failed blocks, keeping playback at the original FFT level.
    let mask=input.some(v=>v>0)?await estimate(input):input;
    for(const gain of [.5,.125]){
      if(mask.every(Number.isFinite))break;
      const retry=await estimate(input.map(v=>v*gain));
      for(let i=0;i<mask.length;i++)if(!Number.isFinite(mask[i]))mask[i]=retry[i];
    }
    if(!mask.every(Number.isFinite)){
      repaired++;
      for(let i=0;i<mask.length;i++){
        if(!Number.isFinite(mask[i]))mask[i]=1/(1+((i%bins)*rate/n/165)**6);
      }
    }
    for(let c=0;c<width;c++){
      const samples=channels[c],block=new Float32Array((end-first)*hop+n-hop);
      block.set(tails[c]);
      const real=new Float64Array(n/2+1),imag=new Float64Array(n/2+1);
      for(let t=first;t<end;t++){
        const base=(c*frames+t-offset)*bins;
        let upper=0;
        for(let k=0;k<bins;k++)upper+=mask[base+k]/bins;
        forward(samples,(t-3)*hop);
        for(let k=0;k<=n/2;k++){
          const gain=k<bins?mask[base+k]:upper;
          real[k]=re[k]*gain;imag[k]=im[k]*gain;
        }
        // Inverse transform by conjugation. Preserve phase and stereo image.
        for(let k=0;k<n;k++){
          const source=k<=n/2?k:n-k;
          re[rev[k]]=real[source];
          im[rev[k]]=k<=n/2?-imag[source]:imag[source];
        }
        transform();
        // Four overlapping periodic Hann windows sum to 1.5 when squared.
        for(let i=0;i<n;i++)block[(t-first)*hop+i]+=re[i]*win[i]/(1.5*n);
      }
      tails[c].set(block.subarray((end-first)*hop));
      for(let i=Math.max(0,(first-3)*hop);i<Math.min(length,(end-3)*hop);i++){
        const sample=block[i-(first-3)*hop];
        solo[i*width+c]=pcm(sample);
        backing[i*width+c]=pcm(samples[i]-sample);
      }
    }
    first=end;
    progress(Math.round(100*end/total),solo,(end-3)*hop);
  }
  return {bass:solo.buffer,backing:backing.buffer,repaired};
}
