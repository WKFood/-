// Run with node --test tests/accuracy.cjs. Exercise the exact offline worker.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const analyse=vm.runInNewContext(html.slice(html.indexOf('function makeFFT('),html.indexOf('// Self-contained ALAC'))+'\nanalyse17');
const rate=12000;

function clicks(bpm,subdivision){
  const audio=new Float32Array(rate*16);
  for(let n=0;n*30/bpm<16;n++){
    const start=Math.round(rate*n*30/bpm);
    const gain=typeof subdivision==='function'?subdivision(n):n%2?subdivision:1;
    for(let i=0;i<960&&start+i<audio.length;i++){
      audio[start+i]=gain*Math.sin(i*.05)*Math.exp(-i/200);
    }
  }
  return audio;
}

for(const [bpm,offbeat] of [
  [66,.14],[72,.25],[85,.15],[96,.2],[120,0],[145,0],[164,0],[190,0],
  [156,.12],[168,.25],[180,.06],[192,.12]
]){
  test('pulse '+bpm,()=>{
    const r=analyse(clicks(bpm,offbeat));
    assert.ok(Math.abs(r.bpm-bpm)<1,'detected '+r.bpm);
    assert.ok(Math.abs(r.beats.length-16*bpm/60)<2);
  });
}

test('a clear triplet accent stays on the original beat',()=>{
  const r=analyse(clicks(160,n=>n%3===0?1:.12));
  assert.ok(Math.abs(r.bpm-320/3)<1,'detected '+r.bpm);
});

const shapes=[
  ['C',[0,4,7]],['Am',[9,12,16]],['CMaj7',[0,4,7,11]],
  ['Fsus4',[5,10,12]],['Gadd9',[7,11,14,21]],['G7',[7,11,14,17]],
  ['Dm7',[2,5,9,12]],['G',[7,11,14]],['C',[0,4,7]]
];
function progression(){
  const audio=new Float32Array(rate*2*shapes.length);
  shapes.forEach(([,notes],bar)=>{
    for(const semitone of [notes[0]-12,...notes]){
      const frequency=130.8128*2**(semitone/12);
      for(let i=0;i<2*rate;i++){
        const phase=2*Math.PI*frequency*i/rate;
        audio[bar*2*rate+i]+=.12*(Math.sin(phase)+.23*Math.sin(2*phase)+.08*Math.sin(3*phase));
      }
    }
  });
  return audio;
}
test('chords at bar centers, including extensions and return to triads',()=>{
  const r=analyse(progression());
  assert.deepEqual(shapes.map((_,i)=>r.chords.findLast(c=>c.t<=2*i+1)?.name),shapes.map(([name])=>name));
  assert.equal(r.key,'C');
});
test('silence',()=>{
  const result=analyse(new Float32Array(rate*5));
  assert.equal(result.bpm,null);
  assert.equal(result.chords.length,0);
});
