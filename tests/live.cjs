const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const source=html.slice(html.indexOf('function livePosition('),html.indexOf('globalThis.createStudio='));
const position=vm.runInThisContext('('+source+')');
const tuningSource=html.slice(html.indexOf('// Presets list physical strings'),html.indexOf('</script>',html.indexOf('// Presets list physical strings')));
const {presets}=vm.runInNewContext(tuningSource+'\nTuning');
const names='C C♯ D E♭ E F F♯ G A♭ A B♭ B'.split(' ');
const qualities={'':[0,4,7],m:[0,3,7],Maj7:[0,4,7,11],m7:[0,3,7,10],
  '7':[0,4,7,10],add9:[0,2,4,7],sus4:[0,5,7]};

test('common shapes, enharmonics and unavailable chords',()=>{
  const guitar=presets.guitar[0].slice(1);
  assert.deepEqual(position('C',guitar,'guitar'),[-1,3,2,0,1,0]);
  assert.deepEqual(position('C',presets.ukulele[0].slice(1),'ukulele'),[0,0,0,3]);
  assert.deepEqual(position('Bb',guitar,'guitar'),position('A♯',guitar,'guitar'));
  assert.equal(position('—',guitar,'guitar'),null);
  assert.equal(position('C13',guitar,'guitar'),null);
  assert.equal(position('C',[],'chromatic'),null);
  assert.equal(position('C/E',guitar,'guitar')[0],0);
});
test('bass respects slash notes and tuning',()=>{
  assert.deepEqual(position('G/B',[23,28,33,38,43],'bass'),[0,-1,-1,-1,-1]);
  assert.deepEqual(position('Dm',[26,33,38,43],'bass'),[0,-1,-1,-1]);
  assert.deepEqual(position('A',[28,33,38,43],'bass'),[-1,0,-1,-1]);
});
for(const mode of ['bass','guitar','ukulele']){
  test(mode+' positions match detected notes across all tunings',()=>{
    for(const [label,...strings] of presets[mode]){
      for(const [root,name] of names.entries()){
        for(const [suffix,intervals] of Object.entries(qualities)){
          const chord=name+suffix;
          const frets=position(chord,strings,mode);
          if(!frets){
            // Some alternate tunings cannot form a complete extended voicing.
            assert.ok(mode!=='bass'&&intervals.length===4,label+' '+chord);
            continue;
          }
          const notes=[];
          frets.forEach((f,i)=>{
            assert.ok(f>=-1&&f<=12);
            if(f>=0)notes.push((strings[i]+f)%12);
          });
          if(mode==='bass')assert.deepEqual(notes,[root]);
          else{
            assert.deepEqual(new Set(notes),new Set(intervals.map(n=>(root+n)%12)));
            const pressed=frets.filter(f=>f>0);
            assert.ok(Math.max(...pressed)-Math.min(...pressed)<=3);
          }
        }
      }
    }
  });
}
