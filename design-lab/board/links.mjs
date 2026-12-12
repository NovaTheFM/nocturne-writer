import { WireMotion } from './wire-motion.mjs';
const NS='http://www.w3.org/2000/svg';
const clamp=(n,lo,hi)=> Math.max(lo,Math.min(hi,n));
function pathFor(a,b,edge,blocks=null){
  const dx=b.x-a.x,dy=b.y-a.y;
  const axis=Math.abs(dx)-a.w-b.w>Math.abs(dy)-a.h-b.h?'x':'y';
  const size=axis==='x'?'w':'h',other=axis==='x'?'y':'x', sign=b[axis]>=a[axis]?1:-1;
  const p={x:a.x,y:a.y},q={x:b.x,y:b.y};
  p[axis]+=sign*(a[size]+5);q[axis]-=sign*(b[size]+(b.w?5:0));
  const compact=b.w && Math.abs(p[axis]-q[axis])<44 && !edge.bend;
  if(compact){
    const half=axis==='x'?'h':'w';
    const low=Math.max(a[other]-a[half],b[other]-b[half]),high=Math.min(a[other]+a[half],b[other]+b[half]);
    if(high-low>40)p[other]=q[other]=(high+low)/2;
  }
  const one={...p},two={...q}, bend=edge.bend||0;
  one[axis]=two[axis]=(p[axis]+q[axis])/2;
  one[other]+=bend*4/3;two[other]+=bend*4/3;
  const line=edge.shape==='line';
  let d=`M${p.x} ${p.y} `+(line?`L${q.x} ${q.y}`:`C${one.x} ${one.y} ${two.x} ${two.y} ${q.x} ${q.y}`);
  const mid={x:(p.x+q.x)/2,y:(p.y+q.y)/2};
  if(!line)mid[other]+=bend;
  if(!line&&!bend&&blocks&&Math.abs(p[axis]-q[axis])>100){
    const span=axis==='x'?'h':'w',start=Math.min(p[axis],q[axis]),end=Math.max(p[axis],q[axis]);
    const near=Math.min(p[other],q[other]),far=Math.max(p[other],q[other]);
    const crossed=blocks.filter(n=>n.id!==a.id&&n.id!==b.id&&
      n[axis]-n[size]>start+16&&n[axis]+n[size]<end-16&&
      n[other]+n[span]>near-8&&n[other]-n[span]<far+8);
    if(crossed.length){
      const clearance=axis==='x'?38:65;
      const upper=Math.min(...crossed.map(n=>n[other]-n[span]))-clearance;
      const lower=Math.max(...crossed.map(n=>n[other]+n[span]))+clearance;
      const lane=Math.abs(upper-mid[other])<Math.abs(lower-mid[other])?upper:lower;
      const enter=Math.min(...crossed.map(n=>n[axis]-n[size]))-10;
      const leave=Math.max(...crossed.map(n=>n[axis]+n[size]))+10;
      const from=sign>0?enter:leave,to=sign>0?leave:enter;
      const xy=(u,v)=>axis==='x'?u+' '+v:v+' '+u;
      const c1=(p[axis]+from)/2,c2=(q[axis]+to)/2;
      mid[axis]=(from+to)/2;mid[other]=lane;
      d='M'+p.x+' '+p.y+' C'+xy(c1,p[other])+' '+xy(c1,lane)+' '+xy(from,lane)
        +' L'+xy(to,lane)+' C'+xy(c2,lane)+' '+xy(c2,q[other])+' '+q.x+' '+q.y;
    }
  }
  const turn=(u,v)=>`translate(${v.x} ${v.y}) rotate(${Math.atan2(v.y-u.y,v.x-u.x)*180/Math.PI})`;
  return {d,mid,compact:compact?axis:null,start:turn(line?q:one,p),end:turn(line?p:two,q)};
}
function visibleBox(v,id){
  let r=v.rects.get(id);
  while(r?.miniature || r?.miniHidden)r=v.rects.get(r.parentId);
  if(!r)return null;
  return {id:r.id,parent:r.parentId,x:r.worldX+r.width/2,y:r.worldY+r.height/2,w:r.width/2,h:r.height/2};
}
function group(svg,id){
  const g=document.createElementNS(NS,'g');
  g.dataset.wire=id;
  g.innerHTML=`<path class="wire-hit"/><path class="wire-line"/><path class="wire-start" d="M-10 -5L0 0L-10 5"/><path class="wire-end" d="M-10 -5L0 0L-10 5"/><g class="wire-caption"><rect height="25" y="-12.5" rx="9"/><text text-anchor="middle" y="4"/></g>`;
  svg.append(g);return g;
}
function paint(g,path,edge,scale){
  const [hit,line,start,end,caption]=g.children;
  if(line.getAttribute('d')!==path.d){
    hit.setAttribute('d',path.d);line.setAttribute('d',path.d);
    start.setAttribute('transform',path.start);end.setAttribute('transform',path.end);
  }
  start.style.display=edge.direction==='both'?'':'none';end.style.display=edge.direction==='none'?'none':'';
  g.classList.toggle('dashed',!!edge.dashed);
  const label=edge.label||'';
  caption.style.display=label&&scale>.37?'':'none';
  if(label && scale>.37){
    const [rect,text]=caption.children;
    if(g.caption!==label || g.zoom!==scale){
      g.caption=label;g.zoom=scale;
      text.textContent=label.length>32?label.slice(0,31)+'…':label;
      const width=Math.ceil(text.getComputedTextLength())+20;
      rect.setAttribute('x',-width/2);rect.setAttribute('width',width);
    }
    const factor=path.compact ? .82 :clamp(1/scale,.8,1.35);
    const x=path.mid.x+(path.compact==='y'?12+factor*rect.width.baseVal.value/2:0);
    const y=path.mid.y-(path.compact==='x'?27:0);
    caption.setAttribute('transform',`translate(${x} ${y}) scale(${factor})`);
  }
}
const controls=(key,items)=>Object.entries(items).map(([value,label])=>`<button type="button" data-prop="${key}" data-value="${value}" title="${label}" aria-label="${label}">${label}</button>`).join('');
const editorMarkup=`<section class="wire-editor" hidden role="dialog" aria-label="Свойства связи">
  <header><strong>Связь</strong><button data-do="redirect" title="Сменить цель" aria-label="Сменить цель"><i class="bx bx-target-lock"></i></button><button data-do="reverse" title="Поменять направление" aria-label="Поменять направление"><i class="bx bx-transfer"></i></button><button data-do="remove" title="Удалить связь" aria-label="Удалить связь"><i class="bx bx-trash"></i></button><button data-do="close" aria-label="Закрыть" title="Закрыть"><i class="bx bx-x"></i></button></header>
  <div class="wire-pair"><span></span><b></b><span></span></div>
  <input type="text" maxlength="60" placeholder="Подпись связи" aria-label="Подпись связи">
  <div class="wire-choice">${controls('direction',{end:'Стрелка',both:'Двойная',none:'Линия'})}</div>
  <div class="wire-choice">${controls('shape',{curve:'Дуга',line:'Прямая'})}${controls('dashed',{toggle:'Пунктир'})}</div>
  <label>Изгиб<input type="range" min="-240" max="240" step="4" value="0" aria-label="Изгиб линии"><button data-do="reset" title="Сбросить изгиб" aria-label="Сбросить изгиб"><i class="bx bx-reset"></i></button></label>
</section>
<div class="wire-guide" hidden><i class="bx bx-link-alt"></i><span></span><button title="Отменить" aria-label="Отменить"><i class="bx bx-x"></i></button></div>`;

export class Wires{
  constructor(v){
    this.v=v;
    this.svg=document.createElementNS(NS,'svg');
    this.svg.classList.add('wires');v.world.prepend(this.svg);
    // Nested cards sit inside opaque containers, above the main connection layer.
    this.foreground=this.svg.cloneNode(false);
    this.foreground.classList.add('nested-wires');v.world.append(this.foreground);
    this.motion=new WireMotion(v);
    this.groups=new Map();this.byId=new Map();this.mode='select';
    v.root.insertAdjacentHTML('beforeend',editorMarkup);
    this.editor=v.root.querySelector('.wire-editor');
    this.guide=v.root.querySelector('.wire-guide');
    this.guide.querySelector('button').onclick=()=>this.setMode('select');
    this.label=this.editor.querySelector('input[type=text]');
    this.range=this.editor.querySelector('input[type=range]');
    for(const input of [this.label,this.range]){
      input.oninput=()=>{
        const r=this.byId.get(this.active);if(!r)return;
        this.began ||= v.history.snapshot(v.board);
        r.edge.label=this.label.value;r.edge.bend=+this.range.value;
        v.controller.repository.changed(v.board.id);this.draw();
      };
      input.onchange=()=>this.commit();
    }
    this.range.onpointerup=()=>requestAnimationFrame(()=>this.position());
    this.editor.onclick=e=>{
      const btn=e.target.closest('button');if(!btn)return;
      const {prop,value,do:action}=btn.dataset;
      if(action==='close')return this.close();
      if(action==='remove')return this.remove();
      if(action==='redirect'){
        const id=this.active,from=this.byId.get(id)?.source.id;
        if(from){this.setMode('link');this.redirect=id;this.choose(from);v.root.focus({preventScroll:true})}
        return;
      }
      this.change((edge,source)=>{
        if(action==='reverse'){
          const target=v.byId.get(edge.to);
          source.links=source.links.filter(item=>item!==edge);
          edge.to=source.id;(target.links||=[]).push(edge);
        }else if(action==='reset')edge.bend=0;
        else if(prop)edge[prop]=prop==='dashed'?!edge.dashed:value;
      });
    };
    this.editor.onkeydown=e=>{
      e.stopPropagation();
      if(e.key==='Escape'||e.key==='Enter'&&e.target===this.label){e.preventDefault();this.close();v.root.focus({preventScroll:true})}
    };
    const on=(target,name,fn,capture=false)=>target.addEventListener(name,fn,{capture,signal:v.abort.signal});
    // A touch click can land on the editor that just appeared beneath the finger.
    on(v.root,'pointerdown',()=>{this.touchAction=false},true);
    on(v.root,'click',e=>{
      if(!this.touchAction||!e.detail)return;
      this.touchAction=false;e.preventDefault();e.stopImmediatePropagation();
    },true);
    on(v.viewport,'pointerdown',e=>this.down(e),true);
    on(v.viewport,'pointermove',e=>this.move(e),true);
    on(v.viewport,'pointerup',e=>this.up(e),true);
    on(v.viewport,'pointercancel',()=>this.cancel(),true);
    on(v.viewport,'contextmenu',e=>{
      const id=e.target.closest('[data-wire]')?.dataset.wire;
      if(id){e.preventDefault();e.stopImmediatePropagation();this.open(id)}
    },true);
    on(window,'blur',()=>{if(this.mode==='link')this.setMode('select')});
    on(document,'pointerdown',e=>{
      if(!this.editor.hidden && !this.editor.contains(e.target) && !e.target.closest('[data-wire]'))this.close();
    },true);
    on(v.root,'keydown',e=>this.key(e),true);
    const record=v.history.record.bind(v.history);
    if(!v.history.wireAware){
      v.history.wireAware=true;
      v.history.record=(before,board)=>{
        const ids=new Set(board.nodes.map(n=>n.id)),old=new Set(before.map(n=>n.id));
        for(const n of board.nodes)if(n.links){
          if(!old.has(n.id))delete n.links;
          else n.links=n.links.filter(link=>ids.has(link.to));
        }
        return record(before,board);
      };
    }
    const pointerDown=v.pointerDown.bind(v);
    v.pointerDown=e=>{
      const hand=v.space;
      if(this.mode==='hand')v.space=true;
      try{pointerDown(e)}finally{v.space=hand}
    };
  }
  name(id){
    const n=this.v.byId.get(id);
    return (n?.ref&&this.v.controller.entities.resolve(n.ref)?.title)||n?.title||n?.text||'Объект';
  }
  ports(el){
    const enabled=this.mode==='link'&&!el.hasAttribute('data-kw-miniature');
    if(!!el.wirePorts===enabled)return;
    if(enabled){
      el.wirePorts=['n','e','s','w'].map(side=>{
        const port=document.createElement('span');
        port.className='wire-port';port.dataset.side=side;
        port.setAttribute('aria-hidden','true');el.append(port);
        return port;
      });
    }else{
      for(const port of el.wirePorts)port.remove();
      delete el.wirePorts;
    }
  }
  draw(){
    const v=this.v,gesture=v.gesture;
    const drag=gesture?.type==='move'&&gesture.moved&&gesture.moving.length?gesture:null;
    if(drag!==this.drag){
      if(this.drag)this.motion.end();
      this.drag=drag;
      if(drag)this.motion.begin(drag,this.byId,this.groups);
    }
    // Keep the old routes stable until the cards land, even across layout changes.
    if(drag){this.onDraw?.();return}
    const stale=new Set(this.groups.keys());
    this.byId.clear();
    const blocks=[...v.rects].filter(([,r])=>!r.parentId).map(([id])=>visibleBox(v,id));
    const sockets=new Map(), pairs=[];
    function assign(box,opposite,axis){
      const positive=opposite[axis]>box[axis];
      const key=box.id+'-'+axis+positive,side=axis==='x'?'y':'x';
      if(!sockets.has(key))sockets.set(key,[]);
      sockets.get(key).push({box,side,order:opposite[side]});
    }
    for(const source of v.board.nodes)for(const edge of source.links||[]){
      if(!v.byId.has(edge.to))continue;
      const a=visibleBox(v,source.id),b=visibleBox(v,edge.to);
      const rec={source,edge};
      this.byId.set(edge.id,rec);
      if(!a||!b||a.id===b.id)continue;
      const axis=Math.abs(a.x-b.x)-a.w-b.w>Math.abs(a.y-b.y)-a.h-b.h?'x':'y';
      assign(a,b,axis);assign(b,a,axis);
      pairs.push({a,b,edge,rec});
    }
    for(const items of sockets.values())if(items.length>1){
      items.sort((a,b)=>a.order-b.order);
      items.forEach(({box,side},i)=>{
        const span=side==='y'?box.h:box.w;
        box[side]+=((i+1)/(items.length+1)-.5)*1.6*span;
      });
    }
    for(const {a,b,edge,rec} of pairs){
      const path=pathFor(a,b,edge,blocks);
      rec.path=path;stale.delete(edge.id);
      let g=this.groups.get(edge.id);
      const layer=a.parent||b.parent?this.foreground:this.svg;
      if(!g){g=group(layer,edge.id);this.groups.set(edge.id,g)}
      this.motion.paint(g,path.d,()=>{
        if(g.parentNode!==layer)layer.append(g);
        paint(g,path,edge,v.view.zoom);
      });
      g.classList.toggle('chosen',this.active===edge.id);
      g.classList.toggle('muted',!!this.active&&this.active!==edge.id);
    }
    for(const id of stale){
      const g=this.groups.get(id);
      this.motion.finish(g);g.remove();this.groups.delete(id);
    }
    if(this.active&&!this.byId.get(this.active)?.path)this.close(false);
    for(const [id,el] of v.elements){
      const edge=this.byId.get(this.active);
      this.ports(el);
      el.classList.toggle('wire-source',id===this.origin);
      el.classList.toggle('wire-target',id===this.target);
      el.classList.toggle('wire-endpoint',!!edge&&(id===edge.source.id||id===edge.edge.to));
    }
    this.position();this.onDraw?.();
  }
  commit(){
    if(!this.began)return;
    const before=this.began;this.began=null;
    if(this.v.history.record(before,this.v.board)){this.v.changed();this.v.render()}
  }
  close(refresh=true){
    this.commit();this.active=null;this.editor.hidden=true;
    if(refresh)this.draw();
  }
  change(fn){
    this.commit();const r=this.byId.get(this.active);if(!r)return;
    this.v.transact(()=>fn(r.edge,r.source));this.sync();
  }
  remove(){
    this.change((edge,source)=>{source.links=source.links.filter(item=>item!==edge)});
    this.close();this.v.root.focus({preventScroll:true});
  }
  open(id,focus=false){
    this.commit();this.setMode('select');this.v.selection.clear();
    this.active=id;this.v.render();
    if(!this.byId.get(id)?.path)return;
    this.editor.hidden=false;this.sync();
    if(focus)this.label.focus({preventScroll:true});
  }
  sync(){
    const r=this.byId.get(this.active);if(!r)return;
    const {source,edge}=r,[from,arrow,to]=this.editor.querySelector('.wire-pair').children;
    from.title=from.textContent=this.name(source.id);
    to.title=to.textContent=this.name(edge.to);
    arrow.textContent={end:'→',both:'↔',none:'—'}[edge.direction];
    this.label.value=edge.label||'';this.range.value=edge.bend||0;
    this.range.parentElement.hidden=edge.shape==='line';
    for(const btn of this.editor.querySelectorAll('[data-prop]')){
      const {prop,value}=btn.dataset;
      btn.setAttribute('aria-pressed',String(prop==='dashed'?!!edge[prop]:edge[prop]===value));
    }
    this.position();
  }
  position(){
    if(this.editor.hidden||this.range.matches(':active'))return;
    const v=this.v,mid=this.byId.get(this.active)?.path?.mid;
    if(!mid)return;
    const {x,y,zoom}=v.view,box=this.editor;
    const w=box.offsetWidth,h=box.offsetHeight,cx=x+mid.x*zoom,cy=y+mid.y*zoom;
    box.style.left=clamp(cx-w/2,8,v.viewport.clientWidth-w-8)+'px';
    box.style.top=clamp(cy+24+h<v.viewport.clientHeight?cy+24:cy-h-24,70,v.viewport.clientHeight-h-8)+'px';
  }

  setMode(mode){
    this.cancel();this.close(false);this.mode=mode;
    this.v.root.dataset.tool=mode;
    for(const b of this.v.root.querySelectorAll('[data-tool-mode]'))b.setAttribute('aria-pressed',String(mode===b.dataset.toolMode));
    this.guide.hidden=mode!=='link';this.hint();this.draw();
  }
  hint(){
    this.guide.querySelector('span').textContent=this.origin?'Выберите второй объект':'Выберите две карточки или потяните за точку';
  }
  cancel(){
    this.temp?.remove();this.temp=null;
    if(this.pointer!=null&&this.v.viewport.hasPointerCapture(this.pointer))this.v.viewport.releasePointerCapture(this.pointer);
    this.pointer=null;this.origin=null;this.target=null;this.redirect=null;
    this.hint();this.draw();
  }
  key(e){
    if(e.target.closest('input,textarea,[contenteditable=true],.knowledge-window,.wire-editor,.studio-list'))return;
    let handled=true;
    if(e.key==='Escape'&&(this.active||this.mode!=='select'))this.setMode('select');
    else if(this.active&&['Delete','Backspace'].includes(e.key))this.remove();
    else if(this.mode==='link'&&e.key==='Enter'&&e.target.dataset.kwNode)this.choose(e.target.dataset.kwNode);
    else if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&['KeyV','KeyH'].includes(e.code))this.setMode({KeyV:'select',KeyH:'hand'}[e.code]);
    else{if(this.active&&(e.ctrlKey||e.metaKey))this.close();handled=false}
    if(handled){e.preventDefault();e.stopImmediatePropagation()}
  }
  choose(id){
    if(this.mode!=='link')return;
    if(!this.origin){this.origin=id;this.hint();this.draw();return}
    const a=this.v.byId.get(this.origin),b=this.v.byId.get(id);
    if(!a||!b||a===b){this.setMode('select');return}
    const existing=a.links?.find(l=>l.to===b.id)||b.links?.find(l=>l.to===a.id);
    if(existing&&this.redirect&&this.redirect!==existing.id){this.v.app.toast('Эти объекты уже связаны.');this.setMode('select');return}
    if(existing){this.open(existing.id);return}
    if(this.redirect){
      const id=this.redirect,record=this.byId.get(id);
      if(record){this.v.transact(()=>{record.edge.to=b.id;record.edge.bend=0});this.open(id)}
      else this.setMode('select');
      return;
    }
    const link={id:crypto.randomUUID(),to:b.id,label:'',shape:'curve',direction:'end',dashed:false};
    this.v.transact(()=>{(a.links||=[]).push(link)});
    this.open(link.id,true);
  }
  down(e){
    if(e.button!==0||this.v.space||this.mode==='hand'||e.target.closest('input,[contenteditable=true],button'))return;
    const edge=e.target.closest('[data-wire]'),node=e.target.closest('[data-kw-node]');
    if(!edge&&this.mode!=='link')return;
    e.stopImmediatePropagation();e.preventDefault();
    this.touchAction=e.pointerType==='touch';
    if(this.pointer!=null)return;
    this.v.controller.closeMenu();this.v.root.focus({preventScroll:true});
    if(edge&&this.mode!=='link'){this.open(edge.dataset.wire);return}
    if(!node){this.setMode('select');return}
    if(this.origin){this.choose(node.dataset.kwNode);return}
    this.choose(node.dataset.kwNode);
    this.pointer=e.pointerId;this.start=this.v.point(e);
    this.v.viewport.setPointerCapture(e.pointerId);
  }
  move(e){
    if(!this.origin || (this.pointer!=null&&this.pointer!==e.pointerId))return;
    const pos=this.v.point(e);
    if(this.pointer!=null&&Math.hypot(pos.x-this.start.x,pos.y-this.start.y)<4&&!this.temp)return;
    const node=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-kw-node]');
    const next=node&&this.v.root.contains(node)&&node.dataset.kwNode!==this.origin?node.dataset.kwNode:null;
    if(this.target!==next){this.target=next;this.draw()}
    const a=visibleBox(this.v,this.origin);
    if(!a)return this.cancel();
    const b=this.target?visibleBox(this.v,this.target):{...this.v.worldPoint(e),w:0,h:0};
    if(!b)return;
    this.temp ||= group(this.foreground,'ghost');
    paint(this.temp,pathFor(a,b,{}),{dashed:!next},1);
  }
  up(e){
    if(e.pointerId!==this.pointer)return;
    e.stopImmediatePropagation();this.move(e);
    this.pointer=null;
    if(this.target)this.choose(this.target);else if(this.temp)this.cancel();
  }
}
