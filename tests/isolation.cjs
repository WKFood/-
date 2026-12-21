const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const fft=html.slice(html.indexOf('function makeFFT('),html.indexOf('function analyse17('));
const pcm=html.slice(html.indexOf('function pcmWave('),html.indexOf('// Physical string order'));
const pitch=html.split('<script id="pitchEngine">')[1].split('</script>')[0];
const engine=fs.readFileSync(__dirname+'/../isolation/engine.js','utf8');
const {separateBass,bassNotes,pcmWave}=vm.runInNewContext(
  pitch+fft+pcm+engine+'\n({separateBass,bassNotes,pcmWave})');
const rate=44100;

// Fixed masks isolate timing, channel order and phase reconstruction from model quality.
for(const length of [73,rate*24+173]){
  test('stereo reconstruction through '+length+' frames, including boundaries',async()=>{
    const left=Float32Array.from({length},(_,i)=>.35*Math.sin(i*.017)+.21*Math.cos(i*2.1));
    const right=Float32Array.from({length},(_,i)=>.4*Math.cos(i*.037));
    const progress=[];
    const result=await separateBass([left,right],async input=>{
      assert.equal(input.length,2*512*1024);
      return input.fill(1,0,input.length/2).fill(.25,input.length/2);
    },p=>progress.push(p));
    assert.equal(progress.at(-1),100);
    if(length>rate*24)assert.ok(progress.length>=3);
    const solo=new Int16Array(result.bass,44),backing=new Int16Array(result.backing,44);
    assert.equal(solo.length,length*2);
    assert.equal(new DataView(result.bass).getUint32(24,true),rate);
    for(let i=0;i<length;i++){
      const l=solo[i*2]/32767,r=solo[i*2+1]/32767;
      assert.ok(Math.abs(l-left[i])<.00002&&Math.abs(r-right[i]*.25)<.00002);
      assert.ok(Math.abs(r+backing[i*2+1]/32767-right[i])<.00004);
      assert.equal(backing[i*2],0);
    }
  });
}
test('mono is duplicated only at model input, silence stays silent',async()=>{
  const input=Float32Array.from({length:rate},(_,i)=>.5*Math.cos(i*.04));
  const result=await separateBass([input],async x=>{
    assert.deepEqual(x.subarray(0,x.length/2),x.subarray(x.length/2));
    return x.fill(0);
  },()=>{});
  assert.equal(result.bass.byteLength,44+rate*2);
  assert.ok(new Int16Array(result.bass,44).every(x=>x===0));
  assert.ok(bassNotes(result.bass,1).keys.every(k=>!k));
});
test('isolated strings B0 to G2 and silent gaps',()=>{
  const notes=[23,28,33,38,43];
  const wav=pcmWave(notes.length*rate,rate,1);
  for(const [index,midi] of notes.entries()){
    const frequency=440*2**((midi-69)/12);
    for(let i=0;i<rate*.7;i++)wav[index*rate+i]=Math.round(9000*Math.sin(2*Math.PI*frequency*i/rate));
  }
  const {keys,step}=bassNotes(wav.buffer,1);
  notes.forEach((midi,index)=>{
    assert.equal(keys[Math.floor((index+.35)*rate/step)],midi);
    assert.equal(keys[Math.floor((index+.85)*rate/step)],0);
  });
});

// Set FRET_BROWSER_TEST=1 with Playwright and Chrome installed for real model inference.
test('offline model separates moving bass, kick and melody',{skip:process.env.FRET_BROWSER_TEST!=='1'},async t=>{
  const browser=await require('playwright').chromium.launch({channel:'chrome'});
  try{
    const page=await browser.newPage();
    await page.goto(pathToFileURL(__dirname+'/../index.html').href);
    const metrics=await page.evaluate(async()=>{
      const rate=44100,length=rate*16;
      const input=new Float32Array(length),target=new Float32Array(length);
      for(let i=0;i<length;i++){
        const time=i/rate,beat=time%.4,at=time%.2;
        const freq=[43.65,65.41,87.31,110,98,55,73.42,82.41][Math.floor(time*5)%8];
        const phase=2*Math.PI*freq*at;
        const kick=.38*Math.sin(310*beat+16*(1-Math.exp(-55*beat)))*Math.exp(-21*beat);
        if(time<8)target[i]=(.21*Math.sin(phase)+.1*Math.sin(2*phase)+.05*Math.sin(3*phase))*
          Math.min(1,at*180)*Math.exp(-4*at);
        input[i]=target[i]+kick+(time<8?.18*Math.sin(2*Math.PI*326*time):0);
      }
      const result=await new Promise((finish,fail)=>{
        startSeparation({finish,fail,progress:()=>{}},[input.slice()]).catch(fail);
      });
      const solo=new Int16Array(result.bass,44);
      const backing=new Int16Array(result.backing,44);
      let energy=0,error=0,kick=0,leak=0,drift=0;
      for(let i=0;i<length;i++){
        const sample=solo[i]/32767;
        drift=Math.max(drift,Math.abs(sample+backing[i]/32767-input[i]));
        if(i<rate*8){energy+=target[i]**2;error+=(sample-target[i])**2}
        if(i>rate*8.1){kick+=input[i]**2;leak+=sample**2}
      }
      const tab=fretPath(bassEvents(result.notes),[28,33,38,43]);
      let correct=0;
      for(let i=0;i<40;i++){
        const t=i*.2+.1;
        const note=tab.find(n=>n.t<=t&&t<n.end);
        if(note&&[28,33,38,43][note.string]+note.fret===[29,36,41,45,43,33,38,40][i%8])correct++;
      }
      return {errorDb:10*Math.log10(error/energy),kickDb:10*Math.log10(leak/kick),drift,correct};
    });
    t.diagnostic(JSON.stringify(metrics));
    assert.ok(metrics.errorDb<-8&&metrics.kickDb<-15&&metrics.drift<.00004);
    assert.ok(metrics.correct>=32);
  }finally{await browser.close()}
});
