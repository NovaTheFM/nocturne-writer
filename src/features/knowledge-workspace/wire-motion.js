import { visualFrames } from '../../core/visual-frames.js';

const NS='http://www.w3.org/2000/svg';
const ease=t=>t<=0?0:t>=1?1:t*t*(3-2*t);
let nextMask=0;

// Move a reveal mask along the original route so dashed lines keep their phase.
function prepare(state){
  const [hit,line,start,end,caption]=state.g.children;
  const mask=document.createElementNS(NS,'mask'),path=document.createElementNS(NS,'path');
  const bounds=hit.getBBox();
  mask.id='wire-reveal-'+(++nextMask);
  mask.setAttribute('maskUnits','userSpaceOnUse');
  for(const [key,value] of Object.entries({x:bounds.x-6,y:bounds.y-6,width:bounds.width+12,height:bounds.height+12}))
    mask.setAttribute(key,value);
  path.setAttribute('d',hit.getAttribute('d'));
  path.setAttribute('pathLength','1');
  path.setAttribute('stroke','white');
  path.setAttribute('stroke-width','7');
  path.setAttribute('stroke-linecap','butt');
  mask.append(path);state.g.append(mask);
  line.setAttribute('mask','url(#'+mask.id+')');
  state.clip={hit,line,start,end,caption,mask,path,length:hit.getTotalLength(),
    startPose:start.getAttribute('transform'),endPose:end.getAttribute('transform')};
}

function releaseClip(state){
  if(!state.clip)return;
  const {line,mask,start,end,caption,startPose,endPose}=state.clip;
  line.removeAttribute('mask');mask.remove();
  start.setAttribute('transform',startPose);end.setAttribute('transform',endPose);
  for(const part of [start,end,caption,line])part.style.removeProperty('opacity');
  state.clip=null;
}

function pointTip(hit,tip,distance,sign){
  if(tip.style.display==='none')return;
  const p=hit.getPointAtLength(distance),q=hit.getPointAtLength(distance-sign*1.5);
  const angle=Math.atan2(p.y-q.y,p.x-q.x)*180/Math.PI;
  tip.setAttribute('transform','translate('+p.x+' '+p.y+') rotate('+angle+')');
}

function reveal(state,progress){
  state.progress=progress;
  state.g.style.visibility=progress>0?'':'hidden';
  if(progress<=0||progress>=1){releaseClip(state);return}
  if(!state.clip)prepare(state);
  const {hit,path,length,line,start,end,caption}=state.clip;
  const {both,fromStart}=state.closing?state.fold:state.spread;
  const from=both?(1-progress)/2:fromStart?1-progress:0;
  const to=from+progress;
  path.setAttribute('stroke-dasharray',progress+' 2');
  path.setAttribute('stroke-dashoffset',-from);
  line.style.opacity=ease(progress/.18);
  start.style.opacity=end.style.opacity=ease((progress-.04)/.22);
  caption.style.opacity=ease((progress-.52)/.34);
  if(fromStart)pointTip(hit,start,from*length,-1);
  if(!fromStart||both)pointTip(hit,end,to*length,1);
}

export class WireMotion {
  constructor(view){
    this.view=view;
    this.states=new Map();
    view.abort.signal.addEventListener('abort',()=>{
      visualFrames.cancel(this.frame);
      for(const g of this.states.keys())this.finish(g);
    },{once:true});
  }
  finish(g){
    const state=this.states.get(g);
    if(!state)return;
    reveal(state,1);g.classList.remove('wire-folding');
    this.states.delete(g);
  }
  schedule(){
    if(this.frame==null)this.frame=visualFrames.request(time=>this.tick(time));
  }
  tick(time){
    this.frame=null;
    let running=false;
    for(const [g,s] of this.states){
      if(!g.isConnected){this.finish(g);continue}
      if(s.closing){
        const fraction=(time-s.begin)/s.duration;
        reveal(s,s.initial*(1-ease(fraction)));
        if(fraction<1){running=true;continue}
        s.closing=false;
        s.refresh?.();s.refresh=null;
      }
      if(s.openAt==null)continue;
      if(time<s.openAt){running=true;continue}
      const fraction=(time-s.openAt)/s.drawTime;
      if(fraction>=1)this.finish(g);
      else{reveal(s,ease(fraction));running=true}
    }
    if(running)this.schedule();
  }
  begin(gesture,records,groups){
    const moving=new Set(gesture.moving);
    const moves=id=>{
      for(let n=this.view.byId.get(id);n;n=this.view.byId.get(n.parentId))
        if(moving.has(n.id))return true;
      return false;
    };
    const now=performance.now(),instant=this.view.app.shouldReduceSurfaceMotion();
    for(const [id,{source,edge}] of records){
      const g=groups.get(id);
      if(!g)continue;
      const a=moves(source.id),b=moves(edge.to);
      if(!a&&!b)continue;
      const previous=this.states.get(g);
      const initial=previous?.progress??1;
      const spread={fromStart:a,both:a&&b};
      const fold=previous?.clip?(previous.closing?previous.fold:previous.spread):spread;
      const state={g,initial,progress:initial,begin:now,duration:Math.max(70,210*initial),
        fold,spread,neighbor:a?edge.to:source.id,origin:a?source.id:edge.to,closing:!instant&&initial>0,clip:previous?.clip};
      this.states.set(g,state);
      g.classList.add('wire-folding');
      if(!state.closing)reveal(state,0);
    }
    this.schedule();
  }
  end(){
    const waiting=[...this.states.values()].filter(s=>s.openAt==null);
    if(!waiting.length)return;
    if(this.view.app.shouldReduceSurfaceMotion()){
      for(const s of waiting)this.finish(s.g);
      return;
    }
    // Sweep clockwise from the top of the new position, regardless of link creation order.
    for(const s of waiting){
      const a=this.view.rects.get(s.origin),b=this.view.rects.get(s.neighbor);
      const x=a&&b?b.worldX-a.worldX+(b.width-a.width)/2:0;
      const y=a&&b?b.worldY-a.worldY+(b.height-a.height)/2:0;
      s.angle=(Math.atan2(x,-y)+2*Math.PI)%(2*Math.PI);
    }
    waiting.sort((a,b)=>a.angle-b.angle);
    const time=Math.max(performance.now()+40,...waiting.map(s=>s.begin+s.duration+16));
    const stagger=Math.min(110,580/Math.max(1,waiting.length-1));
    waiting.forEach((s,i)=>{
      s.openAt=time+i*stagger;
      s.drawTime=380;
    });
    this.schedule();
  }
  paint(g,d,draw){
    const s=this.states.get(g);
    if(!s){draw();return}
    // A fast drop can happen mid-collapse. Finish on the old geometry first.
    if(s.closing){s.refresh=draw;return}
    const changed=s.clip&&s.clip.hit.getAttribute('d')!==d;
    if(changed)releaseClip(s);
    draw();
    if(changed)reveal(s,s.progress);
  }
}
