import { Database } from '/src/core/db.js';
import { saveLocalePreference } from '/src/core/i18n.js';
import { createNode,createWorkspace } from '/src/features/knowledge-workspace/model.js';
const root = document.documentElement;
const pause = ms => new Promise(done => setTimeout(done, ms));
async function example(app) {
  const lore = app.state.lore;
  const people = [
    ['mira', 'Мира', 'Рейн', 'Картограф. Ищет остров, которого нет ни на одной карте.'],
    ['lev', 'Лев', 'Ветров', 'Смотритель. Каждую ночь зажигает огонь ровно в 03:17.']
  ];
  for (const [id,firstName,lastName,body] of people) {
    if (!lore.characters.some(c => c.id === id)) lore.characters.push(app.normalizeCharacter({id,firstName,lastName,body}));
  }
  if (!lore.locations.some(l => l.id === 'tower')) lore.locations.push(app.normalizeLocation({id:'tower',name:'Северный маяк',role:'Свет над затонувшим городом',body:'На краю туманного залива. Его свет указывает путь к затонувшему городу.'}));
  if (!lore.notes.some(n => n.id === 'letter')) lore.notes.push(app.normalizeNote({id:'letter',title:'Письмо без даты',body:'«Если огонь погаснет, иди по звуку. Не верь тому, что увидишь в воде».'}));
  await app.saveLore();
  const title = 'Глава 4. Отлив';
  const doc = app.state.docs.find(d => d.title === title) || await app.createDoc(app.defaultFolderId(), {title,description:'Впервые за тридцать лет вода отступила до самой лестницы маяка.'}, '', {open:false});
  const board = createWorkspace('Тайна северного залива');
  const add = (id,type) => {
    const ref={id,type,worldId:app.state.activeLoreId || 'world'};
    const node=createNode('reference',{id,ref,...app.knowledgeWorkspace.entities.cardSize(ref),order:board.nodes.length});
    board.nodes.push(node);
    return node;
  };
  const mira=add('mira','characters');
  const tower=add('tower','locations');
  const lev=add('lev','characters');
  const letter=add('letter','notes');
  const chapter=add(doc.id,'docs');
  const connect=(a,b,label,dashed=false)=>{
    (a.links ||= []).push({id:crypto.randomUUID(),to:b.id,label,dashed,direction:'end',shape:'curve'});
  };
  connect(mira,tower,'исследует');
  connect(lev,tower,'охраняет');
  connect(mira,letter,'нашла');
  connect(chapter,lev,'упомянут',true);
  connect(letter,chapter,'подсказка',true);
  arrangeDemo(board,{mira,tower,lev,letter,chapter});
  return app.knowledgeWorkspace.repository.create(board.title,board);
}
function arrangeDemo(board,{mira,tower,lev,letter,chapter}){
  const w=innerWidth,h=innerHeight;
  let zoom=Math.min(1.1,(w-110)/1040,(h-198)/710);
  Object.assign(mira,{x:-520,y:-355});Object.assign(lev,{x:300,y:-355});
  Object.assign(tower,{x:-140,y:-270});
  Object.assign(letter,{x:-325,y:45});Object.assign(chapter,{x:65,y:110});
  if(w<700&&w<h){
    const link=letter.links?.find(edge=>edge.to===chapter.id);
    if(link&&(link.bend===undefined||link.bend===-144))link.bend=-154;
    Object.assign(tower,{x:-140,y:-495});
    Object.assign(mira,{x:-270,y:-235});Object.assign(lev,{x:50,y:-235});
    Object.assign(letter,{x:-270,y:185});Object.assign(chapter,{x:20,y:250});
    zoom=Math.min((w-32)/560,(h-250)/990);
  }
  board.camera={x:w/2,y:h/2-4,zoom:Math.max(.2,zoom)};
}
function restoreDemoSizes(controller,board){
  const nodes=Object.fromEntries(board.nodes.map(n=>[n.id,n]));
  const chapter=board.nodes.find(n=>n.ref?.type==='docs'&&n.ref.id===n.id);
  const {mira,tower,lev,letter}=nodes;
  const items=[mira,tower,lev,letter,chapter];
  const mobile=tower?.y===-480;
  const original=mobile?[[-280,-80],[-169,-480],[34,-80],[-280,315],[35,315]]
    :[[-580,-231],[-169,-308],[334,-211],[-444,158],[148,158]];
  const unchanged=items.length===board.nodes.length&&items.every((n,i)=>n&&!n.parentId&&n.x===original[i][0]&&n.y===original[i][1]);
  let resized=0;
  for(const [i,node] of items.entries()){
    if(!node?.ref||node.parentId)continue;
    const expected=i===1?[[338,294]]:i<3?[[246,285]]:[[296,159],[245,177]];
    if(!expected.some(([w,h])=>node.width===w&&node.height===h))continue;
    Object.assign(node,controller.entities.cardSize(node.ref));
    resized++;
  }
  if(unchanged&&resized===5){
    arrangeDemo(board,{mira,tower,lev,letter,chapter});
  }
  if(resized)controller.repository.changed(board.id,{immediate:true});
}
async function start(){
  if(!root.hasAttribute('data-lab-loading') || location.hostname!=='127.0.0.1' || location.port!=='5197') throw Error('Запустите тестовую рабочую область через open.cmd');
  const db = new Database();
  await db.open();
  if (!await db.get('settings','board-preview')) await saveLocalePreference(db,'ru');
  db.db.close();
  await import('/src/main.js');
  const app = window.nocturneApp, until=performance.now()+25000;
  while(!app?.startupInteractionReady){
    if(performance.now()>until) throw Error('Редактор не ответил. Перезагрузите страницу.');
    await pause(40);
  }
  const controller=app.knowledgeWorkspace;
  const marker=await app.db.get('settings','board-preview');
  let board=controller.repository.list().find(record=>!record.locked);
  if(!marker&&!board)board=await example(app);
  if(!marker?.nativeCards){
    const demo=controller.repository.list().find(b=>!b.locked&&b.nodes?.some(n=>n.id==='mira'&&n.ref?.id==='mira'));
    if(demo){
      if(marker?.seeded)restoreDemoSizes(controller,demo);
      const {characters,locations}=app.state.lore;
      for(const item of [...characters,...locations]){
        if(!item.image&&['mira','lev','tower'].includes(item.id))item.image='/lab/'+item.id+'.svg';
        if(item.id==='tower'&&!item.role&&item.body==='На краю туманного залива. Его свет указывает путь к затонувшему городу.')item.role='Свет над затонувшим городом';
      }
      await app.saveLore();
    }
    await app.db.put('settings',{id:'board-preview',seeded:true,nativeCards:true});
  }
  const section = new URLSearchParams(location.search).get('kb');
  if(section !== null) app.openKb(['translator','timeline','notes','locations','workspaces','bookmarks','search'].includes(section) ? section : 'characters');
  else if(board) await controller.openBoard(board.id,'primary');
  else app.openKb('workspaces');
  delete root.dataset.labLoading;
}
start().catch(error=>{
  console.error(error);delete root.dataset.labLoading;
  const message=document.createElement('p');message.className='studio-failure';message.textContent=error.message;document.body.append(message);
});
