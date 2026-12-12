import { visualFrames } from '/src/core/visual-frames.js';
import { ResizeMagnetAxis } from '/src/features/knowledge-workspace/camera.js';
import { isFreeGroup } from '/src/features/knowledge-workspace/layout.js';

const dimensions={x:'width',y:'height'};
const other=axis=>axis==='x'?'y':'x';
const start=(rect,axis)=>axis==='x'?rect.worldX:rect.worldY;
const nearest=(value,origin,step)=>origin+Math.round((value-origin)/step)*step;

function soften(value,anchor,radius,zoom){
  if(anchor==null||!radius)return value;
  const d=value-anchor,t=Math.min(1,Math.abs(d)/radius);
  return value-d*(1-t*t)**2*Math.min(1,16/(radius*zoom));
}

function targets(view,rects,box,parentId,exclude,axis,resize=''){
  const {zoom}=view.view,side=other(axis),size=dimensions[axis],span=dimensions[side];
  const output=[];
  const low=box[side],high=low+box[span];
  const screen=view.viewport[axis==='x'?'clientHeight':'clientWidth'];
  for(const [id,r] of rects){
    if(r.parentId!==parentId||r.miniature||r.miniHidden||exclude.has(id)||id.startsWith('__slot'))continue;
    const a=start(r,side),b=a+r[span];
    if(view.view[side]+b*zoom<0||view.view[side]+a*zoom>screen)continue;
    const gap=Math.max(0,a-high,low-b)*zoom;
    if(gap>Math.max(420,screen*.8))continue;
    const left=start(r,axis),right=left+r[size];
    function add(kind,value,penalty=0){
      const delta=Math.abs(value-box[axis])*zoom;
      if(delta>17)return;
      output.push({key:id+'/'+kind,value,delta,score:delta+penalty+gap*.004});
    }
    if(resize){
      const edge=resize==='min'?left:right;
      add('edge',edge);
      add('size',box.fixed+(resize==='min'?-1:1)*r[size],1);
    }else{
      add('min',left);
      add('max',right-box[size]);
      add('center',left+(r[size]-box[size])/2,.4);
      if(gap<40){
        const spacing=view.board.gridSize;
        add('before',left-spacing-box[size],1);
        add('after',right+spacing,1);
      }
    }
  }
  return output;
}

function choose(items,old,enter=12,leave=17){
  const sticky=items.find(item=>item.key===old?.key&&item.delta<=leave);
  const best=items.filter(item=>item.delta<=enter).sort((a,b)=>a.score-b.score)[0];
  if(sticky&&(!best||sticky.delta<=best.delta+3))return sticky;
  return best;
}

class Placement {
  constructor(view,options){
    this.view=view;
    this.options=options;
    this.reset();
  }
  reset(){
    this.locks={};this.cells={};this.last=null;this.anchors={};this.parentId=undefined;
  }
  update(raw,drag,pointer,unused,zoom,now){
    const g=this.view.gesture;
    let shape=raw;
    if(g.moving.length>1){
      const rects=g.moving.map(id=>g.base.get(id)).filter(Boolean);
      const x=Math.min(...rects.map(r=>r.x)),y=Math.min(...rects.map(r=>r.y));
      shape={x:raw.x+x-g.base.get(g.nodeId).x,y:raw.y+y-g.base.get(g.nodeId).y,
        width:Math.max(...rects.map(r=>r.x+r.width))-x,height:Math.max(...rects.map(r=>r.y+r.height))-y};
    }
    const dx=shape.x-raw.x,dy=shape.y-raw.y;
    const parent=this.view.byId.get(g.activeContainerId);
    const result=this.resolve(shape,pointer,g.targets,parent,new Set(g.moving),g.input.altKey,now);
    for(const box of [result.preview,result.candidate])if(box){box.x-=dx;box.y-=dy}
    return result;
  }
  resolve(box,pointer,rects,parent,exclude,altKey,now){
    const v=this.view,options=this.options(parent,{altKey});
    if(!options.align&&!options.magnet){
      this.reset();return {candidate:null,preview:null,pending:false};
    }
    if(this.parentId!==options.parentId){
      this.reset();
      this.parentId=options.parentId;
    }
    const pos={...box},step=options.gridSize;
    const margin=Math.min(step*.16,3/v.view.zoom);
    let pending=false,candidate=null,snapped=options.align;
    for(const axis of ['x','y']){
      this.anchors[axis]=options.align;
      if(options.align){
        const relative=box[axis]-options.gridOrigin[axis];
        const previous=this.cells[axis];
        // Require a deliberate crossing in either direction at a cell boundary.
        if(previous==null||Math.abs(relative-previous)>step/2+margin)
          this.cells[axis]=nearest(relative,0,step);
        pos[axis]=options.gridOrigin[axis]+this.cells[axis];
      }else delete this.cells[axis];
      if(!options.magnet){delete this.locks[axis];continue}
      const old=this.locks[axis];
      const items=targets(v,rects,box,options.parentId,exclude,axis);
      const held=old?.confirmed&&items.find(item=>item.value===old.value);
      const m=held||choose(items,old);
      if(!m){delete this.locks[axis];continue}
      const speed=this.last?Math.abs(pointer[axis]-this.last[axis])/Math.max(8,now-this.last.time):0;
      m.since=m.value===old?.value&&speed<.65?old.since:now;
      m.confirmed=!!held||now-m.since>=80;
      this.locks[axis]=m;
      candidate||={...pos};candidate[axis]=m.value;
      if(!m.confirmed){pending=true;continue}
      snapped=true;this.anchors[axis]=true;pos[axis]=m.value;
    }
    this.offset={x:pos.x-box.x,y:pos.y-box.y};
    this.last={...pointer,time:now};
    return {candidate,preview:snapped?pos:null,pending};
  }
}

class SizeAxis extends ResizeMagnetAxis {
  constructor(view,g,axis){
    super();this.view=view;this.g=g;this.axis=axis;
  }
  reset(){super.reset();this.match=null;this.target=null}
  update(value,allowed,zoom,dt){
    const {view:v,g,axis}=this,base=g.base.get(g.nodeId);
    const minEdge=g.edge.includes(axis==='x'?'w':'n'),sign=minEdge?-1:1;
    const fixed=base[axis]+(minEdge?base[dimensions[axis]]:0);
    const edge=fixed+sign*value;
    const options=v.snapOptions(v.byId.get(base.parentId),g.input);
    const box={...base,[axis]:edge,fixed};
    const candidates=v.board.magnet&&!g.input.altKey
      ?targets(v,g.targets,box,base.parentId,new Set([g.nodeId]),axis,minEdge?'min':'max'):[];
    const eligible=candidates.filter(m=>allowed.some(a=>!a.spacing&&Math.abs(a.value-sign*(m.value-fixed))<.001));
    if(g.input.altKey){this.reset();return value}
    const match=choose(eligible,this.match,7,15);
    // Keep the last real target while the native release animation settles.
    if(match)this.target={key:match.key,value:sign*(match.value-fixed)};
    if(this.target&&v.board.magnet){
      const result=super.update(value,[this.target],zoom,dt);
      this.match=this.key?match:null;
      if(this.key||this.pending)return result;
      this.target=null;
    }
    this.match=null;
    this.anchor=options.align?sign*(nearest(edge,options.gridOrigin[axis],options.gridSize)-fixed):null;
    return this.display=soften(value,this.anchor,options.gridSize/2,zoom);
  }
}

// Integrate the visible copy separately from the exact drop coordinates.
// Free axes follow the pointer, locked axes settle without overshooting.
function previewMotion(view){
  const moving=new Set(),response=.036;
  let frame=null;
  function paint(record){
    const {x,y}=record.position;
    record.element.style.transform='translate3d('+x+'px,'+y+'px,0)';
  }
  function tick(now){
    frame=null;
    for(const record of moving){
      if(!record.element.isConnected){moving.delete(record);continue}
      const dt=Math.max(0,Math.min(40,now-record.time));
      record.time=now;
      const motion=Math.exp(-Math.max(0,now-record.inputTime)/45);
      let settled=true;
      for(const axis of ['x','y']){
        const delta=record.position[axis]-record.goal[axis];
        if(Math.abs(delta)*view.view.zoom<.05){
          record.position[axis]=record.goal[axis];record.velocity[axis]=0;
          continue;
        }
        settled=false;
        const rate=response*(1-.76*motion*record.follow[axis]);
        const decay=Math.exp(-rate*dt),speed=record.velocity[axis];
        const term=(speed+rate*delta)*dt;
        record.position[axis]=record.goal[axis]+(delta+term)*decay;
        record.velocity[axis]=(speed-rate*term)*decay;
      }
      paint(record);
      if(settled)moving.delete(record);
    }
    if(moving.size)frame=visualFrames.request(tick);
  }
  view.abort.signal.addEventListener('abort',()=>{visualFrames.cancel(frame);moving.clear()},{once:true});
  return (record,rect,placement,layer)=>{
    const {element}=record;
    const fresh=!record.position||element.parentNode!==layer;
    if(element.parentNode!==layer)layer.append(element);
    const raw={x:rect.x-placement.offset.x,y:rect.y-placement.offset.y};
    const now=performance.now();
    if(fresh||view.app.shouldReduceSurfaceMotion()){
      moving.delete(record);
      record.position={x:rect.x,y:rect.y};
      record.velocity={x:0,y:0};record.travel={x:0,y:0};record.follow={x:0,y:0};
    }else{
      const zoom=view.view.zoom,decay=Math.exp(-(now-record.inputTime)/65);
      for(const axis of ['x','y']){
        // Signed travel cancels tiny reversals. During a sweep, carry the copy
        // with the pointer and damp only its residual snap offset.
        const step=raw[axis]-record.raw[axis];
        const recent=record.travel[axis]*decay;
        const t=Math.max(0,Math.min(1,(Math.abs(recent)*zoom-2.5)/7));
        const follow=placement.anchors[axis]?t*t*(3-2*t):1;
        record.follow[axis]=follow;
        record.travel[axis]=recent+step;
        record.position[axis]+=step*follow;
        const limit=Math.max(21/zoom,Math.abs(placement.offset[axis]));
        const distance=record.position[axis]-raw[axis];
        if(Math.abs(distance)>limit)record.position[axis]=raw[axis]+Math.sign(distance)*limit;
        const delta=rect[axis]-record.position[axis];
        if(delta*record.velocity[axis]<=0)record.velocity[axis]=0;
        else record.velocity[axis]=Math.sign(delta)*Math.min(Math.abs(record.velocity[axis]),response*(1-.76*follow)*Math.abs(delta));
        if(Math.abs(delta)>.001&&!moving.has(record)){
          record.time=now;moving.add(record);
        }
      }
      if(moving.size&&frame===null)frame=visualFrames.request(tick);
    }
    record.inputTime=now;
    record.goal=rect;
    record.raw=raw;
    paint(record);
  };
}

export function enableSnapping(v){
  const camera=v.applyCamera.bind(v);
  v.applyCamera=value=>{
    camera(value);
    const step=v.board.gridSize*value.zoom;
    v.viewport.style.setProperty('--snap-cell',step+'px');
    v.viewport.classList.toggle('fine-grid',step<12);
  };
  const labels={
    grid:'Показать сетку',
    align:'Привязка к сетке · Alt для свободного перемещения',
    magnet:'Магнит к объектам · Alt для свободного перемещения'
  };
  for(const [name,title] of Object.entries(labels)){
    const button=v.root.querySelector('[data-kw-action="'+name+'"]');
    button.title=title;button.setAttribute('aria-label',title.split(' · ')[0]);
  }
  // Only the landing proposal resolves constraints. The native drag path stays 1:1.
  const options=v.snapOptions.bind(v);
  v.snapOptions=(parent,event)=>v.gesture?.type==='move'
    ?{...options(parent,event),align:false,magnet:false}:options(parent,event);
  const update=v.updateInteraction.bind(v);
  v.updateInteraction=now=>{
    const g=v.gesture;
    if(g?.type==='move'&&!(g.magnet instanceof Placement))g.magnet=new Placement(v,options);
    if(g?.type==='resize'&&!(g.sizeX instanceof SizeAxis)){
      g.sizeX=new SizeAxis(v,g,'x');g.sizeY=new SizeAxis(v,g,'y');
    }
    update(now);
  };

  const movePreview=previewMotion(v);
  v.motion.proposal=(key,source,rect,layer)=>{
    let record=v.motion.proposals.get(key);
    if(record&&record.source!==source){
      v.motion.clearProposals({keys:[key],immediate:true});
      record=null;
    }
    if(!record){
      const element=source.cloneNode(true);
      element.classList.remove('kw-selected','kw-pressed','kw-dragging','sortable-ghost','sortable-chosen','knowledge-pressed');
      element.classList.add('kw-placement-preview');
      element.inert=true;
      element.setAttribute('aria-hidden','true');
      for(const node of [element,...element.querySelectorAll('[data-kw-node],[id],[data-kw-mini]')]){
        for(const attr of ['id','data-kw-node','data-kw-mini'])node.removeAttribute(attr);
      }
      Object.assign(element.style,{left:'0',top:'0',zIndex:'80',opacity:'0'});
      record={element,source};
      v.motion.proposals.set(key,record);
    }
    const {element}=record;
    element.style.width=rect.width+'px';element.style.height=rect.height+'px';
    movePreview(record,rect,key==='external'?v.externalSnap:v.gesture.magnet,layer);
    if(record.started&&!record.exit)return;
    const opacity=record.started?getComputedStyle(element).opacity:0;
    record.started=true;
    record.exit=null;
    source.removeAttribute('data-kw-opaque-release');
    element.style.opacity='.4';
    v.app.runMotion(element,[{opacity},{opacity:.4}],{channel:'workspace-proposal',duration:140,fill:'backwards',startFromCurrent:false});
  };
  const release=v.pointerUp.bind(v);
  v.pointerUp=e=>{
    const g=v.gesture;
    if(g?.moved&&g.input&&g.pointerId===e.pointerId&&['move','resize'].includes(g.type)){
      if(e.clientX!==g.input.clientX||e.clientY!==g.input.clientY||e.altKey!==g.input.altKey){
        g.input={clientX:e.clientX,clientY:e.clientY,altKey:e.altKey};
        v.scheduleInteraction();
      }
    }
    release(e);
  };
  const modifier=e=>{
    if(e.key!=='Alt'||e.repeat)return;
    const g=v.gesture;
    if(g?.moved&&g.input&&['move','resize'].includes(g.type)){
      e.preventDefault();g.input.altKey=e.altKey;v.scheduleInteraction();
    }
    const ext=v.controller.external;
    if(ext?.view===v){ext.bypass=e.altKey;v.controller.previewExternal(v,ext.point)}
  };
  for(const type of ['keydown','keyup'])window.addEventListener(type,modifier,{capture:true,signal:v.abort.signal});
  v.externalSnap=new Placement(v,options);
}

export function enableExternalSnapping(controller){
  const track=controller.trackExternal.bind(controller),preview=controller.previewExternal.bind(controller);
  const clear=controller.clearDrop.bind(controller),finish=controller.finishExternal.bind(controller);
  let frame;
  function reset(ext){
    cancelAnimationFrame(frame);
    const v=ext?.snapView;
    if(!v)return;
    v.externalSnap.reset();
    v.motion.clearProposals({keys:['external']});
    ext.snapView=null;ext.snapPosition=null;
  }
  controller.trackExternal=e=>{
    if(controller.external)controller.external.bypass=!!e.altKey;
    track(e);
  };
  controller.previewExternal=(v,point)=>{
    preview(v,point);
    const ext=controller.external;
    if(!ext||!v.externalSnap)return;
    if(!point||ext.cancelled){if(ext.snapView===v)reset(ext);return}
    if(ext.snapView!==v){reset(ext);ext.snapView=v}
    const parent=v.byId.get(v.externalPreview?.parentId);
    if(parent&&!isFreeGroup(parent)){reset(ext);return}
    cancelAnimationFrame(frame);
    function draw(){
      if(ext!==controller.external||ext.cancelled||v.abort.signal.aborted){reset(ext);return}
      const size=controller.entities.cardSize(ext.ref),world=v.worldPoint(point);
      const raw={...size,x:world.x-ext.grip.x*size.width,y:world.y-ext.grip.y*size.height};
      const result=v.externalSnap.resolve(raw,v.point(point),v.rects,parent,new Set(),ext.bypass,performance.now());
      ext.snapPosition=result.preview;
      if(result.preview&&ext.source){
        v.motion.proposal('external',ext.source,result.preview,v.world);
      }else v.motion.clearProposals({keys:['external']});
      if(result.pending)frame=requestAnimationFrame(draw);
    }
    draw();
  };
  controller.clearDrop=()=>{reset(controller.external);clear()};
  controller.finishExternal=event=>{
    const ext=controller.external,v=ext?.snapView,pos=ext?.snapPosition;
    if(v&&pos&&!ext.cancelled){
      const size=controller.entities.cardSize(ext.ref),rect=v.viewport.getBoundingClientRect();
      ext.point={clientX:rect.left+v.view.x+(pos.x+ext.grip.x*size.width)*v.view.zoom,
        clientY:rect.top+v.view.y+(pos.y+ext.grip.y*size.height)*v.view.zoom};
    }
    reset(ext);
    return finish(event);
  };
}
