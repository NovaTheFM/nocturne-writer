import { escapeHtml as esc } from '/src/core/utils.js';
import { enableSnapping } from './snap.mjs';
import { Wires } from './links.mjs';
export { enhance };
const icon=name=>name==='connection'
  ? '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><circle cx="4" cy="18" r="2.3"/><path d="M6.3 18C15 18 8 6 17 6h4m-4-4 4 4-4 4"/></svg>'
  : `<i class="bx bx-${name}" aria-hidden="true"></i>`;
const btn=(name,title,attrs)=>`<button type="button" ${attrs} aria-label="${title}" title="${title}">${icon(name)}</button>`;
const mode=(id,name,title)=>btn(name,title,`data-tool-mode="${id}" aria-pressed="false"`);
const divide='<span class="kw-tool-divider"></span>';
function toolbar(v,w){
  const root=v.root,q=s=>root.querySelector(s),action=id=>q(`[data-kw-action="${id}"]`);
  const center=document.createElement('div');
  center.className='studio-tools';
  center.innerHTML=mode('select','pointer','Выбор (V)')+mode('hand','move','Перемещение холста (H)')+mode('link','connection','Связь')+divide+
    btn('text','Добавить текст','data-studio="text"')+btn('folder-plus','Создать папку','data-studio="folder"')+btn('collection','Сгруппировать или создать группу','data-studio="group"');
  q('.kw-top-actions').before(center);
  const a=q('.kw-top-actions');
  a.insertAdjacentHTML('beforeend',`<button type="button" class="studio-links" aria-label="Связи" title="Связи" aria-expanded="false">${icon('git-branch')}<span>Связи</span><b>0</b></button>`);
  a.append(action('undo'),action('redo'));
  a.insertAdjacentHTML('beforeend',divide);
  a.append(action('search'),q('.studio-links'),a.querySelector('[data-kw-action=add]'),action('area-menu'));
  center.append(action('create'));
  q('.kw-camera-tools .kw-tool-divider')?.remove();
  q('.kw-navigation').append(q('.kw-status'));
  q('.kw-navigation').insertAdjacentHTML('afterbegin','<div class="studio-emblem">'+icon('shape-circle')+'</div>');
  q('.kw-bottom').insertAdjacentHTML('afterbegin',`<div class="atlas"><svg role="img" aria-label="Карта холста" viewBox="0 0 166 94"></svg>${btn('chevrons-down','Скрыть мини-карту','class="atlas-toggle"')}</div>`);
  q('.atlas-toggle').onclick=e=>{
    const collapsed=q('.atlas').classList.toggle('folded');
    e.currentTarget.innerHTML=icon(collapsed?'map':'chevrons-down');
    e.currentTarget.title=collapsed?'Показать мини-карту':'Скрыть мини-карту';
    e.currentTarget.setAttribute('aria-label',e.currentTarget.title);
  };
  center.onclick=e=>{
    const button=e.target.closest('button');
    if(!button)return;
    const {toolMode,studio}=button.dataset;
    if(toolMode){w.setMode(w.mode===toolMode?'select':toolMode);v.root.focus({preventScroll:true});return}
    w.setMode('select');
    if(!studio)return;
    if(studio==='group'&&v.selection.size>1){v.groupSelection();return}
    const pos=v.insertionPoint();
    for(let n=0;n<8&&v.board.nodes.some(item=>Math.abs(item.x-pos.x)<16&&Math.abs(item.y-pos.y)<16);n++){pos.x+=32;pos.y+=32}
    const node=v.addNode(studio,{},pos);
    if(studio==='text')v.editText(node);
  };
  root.addEventListener('click',e=>{
    if(e.target.closest('.kw-top-actions,.kw-navigation')&&w.mode!=='select')w.setMode('select');
  },true);
  w.setMode('select');
}

function indexPanel(v,w){
  const toggle=v.root.querySelector('.studio-links');
  v.root.insertAdjacentHTML('beforeend',`<aside class="studio-list" hidden>
    <header><strong>Связи</strong>${btn('x','Закрыть','data-list="dismiss"')}</header>
    <div class="studio-filter">${icon('search')}<input placeholder="Объект или подпись" aria-label="Поиск связей"></div>
    <div class="studio-results"></div></aside>`);
  const panel=v.root.querySelector('.studio-list'),results=panel.querySelector('.studio-results'),input=panel.querySelector('input');
  function refresh(){
    toggle.querySelector('b').textContent=w.byId.size;
    if(panel.hidden)return;
    const query=input.value.trim().toLocaleLowerCase();
    const html=[...w.byId].map(([id,{source,edge}])=>{
      const from=w.name(source.id),to=w.name(edge.to);
      if(!`${from} ${to} ${edge.label}`.toLocaleLowerCase().includes(query))return '';
      return `<button data-index="${esc(id)}">
        <span>${esc(edge.label||'Без подписи')}</span><small>${esc(from)} ${edge.direction==='both'?'↔':edge.direction==='none'?'—':'→'} ${esc(to)}</small></button>`;
    }).join('')||`<p>${query?'Совпадений нет':'Нажмите «Связь» на панели и выберите два объекта.'}</p>`;
    if(results.__html!==html){results.innerHTML=html;results.__html=html}
  }
  function show(open){
    panel.hidden=!open;toggle.setAttribute('aria-expanded',String(open));refresh();
    if(open)input.focus({preventScroll:true});
  }
  toggle.onclick=()=>show(panel.hidden);
  panel.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape'){show(false);toggle.focus()}};
  input.oninput=refresh;
  panel.onclick=async e=>{
    const b=e.target.closest('button');if(!b)return;
    const {index}=b.dataset;
    show(false);
    const r=w.byId.get(index);if(!r)return;
    if(!r.path){await v.focusObject(r.source.id,{expand:true});await v.focusObject(r.edge.to,{expand:true});w.draw()}
    const mid=w.byId.get(index)?.path?.mid;if(!mid)return;
    v.camera.to({zoom:1,x:v.viewport.clientWidth/2-mid.x,y:v.viewport.clientHeight*.36-mid.y});
    w.open(index);
  };
  document.addEventListener('pointerdown',e=>{if(!panel.hidden&&!panel.contains(e.target)&&!toggle.contains(e.target))show(false)},{signal:v.abort.signal,capture:true});
  return refresh;
}

function miniMap(v,w){
  const map=v.root.querySelector('.atlas svg');
  let transform;
  function draw(){
    const nodes=[...v.rects.values()].filter(r=>!r.parentId),{zoom,x,y}=v.view;
    const width=v.viewport.clientWidth/zoom,height=v.viewport.clientHeight/zoom;
    let l=-x/zoom,t=-y/zoom,r=l+width,b=t+height;
    for(const n of nodes){l=Math.min(l,n.worldX);t=Math.min(t,n.worldY);r=Math.max(r,n.worldX+n.width);b=Math.max(b,n.worldY+n.height)}
    const scale=Math.min(152/(r-l),80/(b-t)),ox=83-(r+l)*scale/2,oy=47-(b+t)*scale/2;
    transform={scale,ox,oy};
    const html=`<g transform="translate(${ox} ${oy}) scale(${scale})">`+
      [...w.byId.values()].map(({path,edge})=>path&&!(w.drag&&w.motion.states.has(w.groups.get(edge.id)))?`<path d="${path.d}"/>`:'').join('')+
      nodes.map(n=>`<rect x="${n.worldX}" y="${n.worldY}" width="${n.width}" height="${n.height}" rx="16" class="${v.selection.has(n.id)?'picked':''}"/>`).join('')+
      `<rect class="map-view" x="${-x/zoom}" y="${-y/zoom}" width="${width}" height="${height}" rx="22"/></g>`;
    if(map.__html!==html){map.innerHTML=html;map.__html=html}
  }
  map.onpointerdown=e=>{
    const box=map.getBoundingClientRect(),{scale,ox,oy}=transform;
    const x=((e.clientX-box.left)*166/box.width-ox)/scale,y=((e.clientY-box.top)*94/box.height-oy)/scale;
    v.camera.to({zoom:v.view.zoom,x:v.viewport.clientWidth/2-x*v.view.zoom,y:v.viewport.clientHeight/2-y*v.view.zoom});
  };
  return draw;
}

function enhance(v){
  v.root.classList.add('studio');
  v.fit=(nodes=v.board.nodes.filter(n=>!n.parentId))=>{
    const boxes=nodes.map(n=>v.rects.get(n.id)).filter(Boolean);
    if(!boxes.length)return v.camera.to({x:0,y:0,zoom:1});
    const width=v.viewport.clientWidth,height=v.viewport.clientHeight;
    const minX=Math.min(...boxes.map(r=>r.worldX)),maxX=Math.max(...boxes.map(r=>r.worldX+r.width));
    const minY=Math.min(...boxes.map(r=>r.worldY)),maxY=Math.max(...boxes.map(r=>r.worldY+r.height));
    const zoom=Math.max(.15,Math.min(1.25,(width-(width>700?90:32))/(maxX-minX),(height-(width>820?185:222))/(maxY-minY)));
    v.camera.to({zoom,x:(width-(maxX+minX)*zoom)/2,y:(height-(maxY+minY)*zoom)/2+(width<=820?18:0)});
  };
  enableSnapping(v);
  const w=new Wires(v);
  toolbar(v,w);
  const index=indexPanel(v,w),map=miniMap(v,w);
  const paint=v.renderVisible.bind(v),camera=v.applyCamera.bind(v);
  v.renderVisible=(...args)=>{paint(...args);w.draw()};
  v.applyCamera=value=>{camera(value);w.position();map()};
  w.onDraw=()=>{index();map()};
  v.render();
  return w;
}
