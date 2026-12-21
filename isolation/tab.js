// Turn stable pitch frames into note events. Bridge brief dropouts only
// within the same pitch, and split repeated plucks at an energy rebound.
function bassEvents({keys,step,levels}){
  const seconds=step/44100,notes=[];
  for(let i=0;i<keys.length;){
    const midi=keys[i],start=i++;
    if(!midi)continue;
    while(i<keys.length){
      if(!keys[i]&&keys[i+1]===midi&&seconds<.04)i++;
      if(keys[i]!==midi)break;
      if(levels&&keys[i-1]===midi&&(i-start)*seconds>=.1&&levels[i]>3.5*levels[i-1]&&
         levels[i+1]>2*levels[i-1]&&keys[i+1]===midi)break;
      i++;
    }
    if((i-start)*seconds>=.07)notes.push({t:start*seconds,end:i*seconds,midi});
  }
  return notes;
}

// Minimize hand shifts across a phrase. Never fold an out-of-range pitch
// into another octave just to fit the selected instrument.
function fretPath(notes,strings){
  const result=[];
  let row=[];
  function finish(){
    if(!row.length)return;
    const phrase=[];
    let best=row.reduce((a,b)=>a.cost<b.cost?a:b);
    while(best){
      const {note,string,fret}=best;
      phrase.push({...note,string,fret});
      best=best.previous;
    }
    result.push(...phrase.reverse());
    row=[];
  }
  for(const note of notes){
    if(row.length&&note.t-row[0].note.end>.65)finish();
    const next=[];
    for(let string=0;string<strings.length;string++){
      const fret=note.midi-strings[string];
      if(fret<0||fret>24)continue;
      let previous=null,cost=Infinity;
      for(const prev of row){
        const shift=fret&&prev.fret?Math.abs(fret-prev.fret):0;
        const move=prev.cost+.4*Math.abs(string-prev.string)+.25*shift+Math.max(0,shift-4);
        if(move<cost){previous=prev;cost=move}
      }
      const effort=.09*fret+.3*Math.max(0,fret-7);
      next.push({note,string,fret,cost:effort+(previous?cost:0),previous});
    }
    if(!next.length)finish();
    row=next;
  }
  finish();
  return result;
}
