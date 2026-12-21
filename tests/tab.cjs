const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {bassEvents,fretPath}=vm.runInThisContext(fs.readFileSync(__dirname+'/../isolation/tab.js','utf8')+'\n;({bassEvents,fretPath})');

test('bridge brief dropouts, preserve rests and repeated plucks',()=>{
  const keys=[28,28,28,0,28,28,28,28,28,28,28,28,0,0,33,33,33,33];
  const levels=[4,3,2,0,1,.5,4,3,2,1,.8,.5,0,0,4,3,2,1];
  const notes=bassEvents({keys,levels,step:1103});
  assert.deepEqual(notes.map(n=>n.midi),[28,28,33]);
  assert.ok(Math.abs(notes[1].t-.15)<.001);
  assert.ok(notes[1].end<notes[2].t);
});
test('legacy cached notes and distinct phrases stay in playback order',()=>{
  const notes=bassEvents({keys:[28,28,...Array(16).fill(0),38,38,40,40],step:2205});
  const tab=fretPath(notes,[28,33,38,43]);
  assert.deepEqual(tab.map(n=>n.t),[0,.9,1]);
  assert.deepEqual(tab.map(n=>n.fret),[0,0,2]);
});
test('fret and string reconstruct absolute pitch without octave substitution',()=>{
  for(const strings of [[28,33,38,43],[23,28,33,38,43],[23,28,33,38,43,48],[26,33,38,43]]){
    const notes=Array.from({length:60},(_,i)=>({midi:20+i,t:i*.2,end:i*.2+.18}));
    const tab=fretPath(notes,strings);
    assert.equal(tab.length,strings.at(-1)+25-strings[0]);
    for(const note of tab){
      assert.equal(strings[note.string]+note.fret,note.midi);
      assert.ok(note.fret>=0&&note.fret<=24);
    }
  }
});
