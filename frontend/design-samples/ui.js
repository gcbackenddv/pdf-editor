// Interactive visual concepts. State is scoped to the sample and never sent to the server.
const design = Number(new URLSearchParams(location.search).get('design')) || 1;
const classic = design === 1, studio = design === 2, night = design === 3, focusMode = design === 4, atlas = design === 5;
const accent = ['#ed2939','#2461f5','#b199ff','#e9652a','#087c68'][design - 1];
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const app = $('#app');
app.className = 'd'+design;
app.style.setProperty('--accent',accent);
const safe = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const button = (id, ico, title, label='', cls='',size=18) =>
  `<button class="${cls}" data-do="${id}" title="${title}" aria-label="${title}">${ico?icon(ico,size):''}${label?'<span>'+label+'</span>':''}</button>`;
const rule = '<i class="rule"></i>';
const action = (id,ico,label,cls='')=>button(id,ico,label,label,cls,17);
const tools = [
 ['select','MousePointer2','Select'],['hand','Hand','Hand'],['edit','TextCursorInput','Edit text'],
 ['add','Type','Add text'],['highlight','Highlighter','Highlight'],['sign','Signature','Sign'],
 ['draw','PenLine','Draw'],['shape','Shapes','Shapes'],['image','Image','Image'],['erase','Eraser','Whiteout'],['crop','Crop','Crop']
];
const toolset = (options=tools,labels=false)=>options.map(([id,ico,name])=>button(id,ico,name,labels?name:'','tool'+(id==='edit'?' active':''),19)).join('');
const undo = button('undo','Undo2','Undo')+button('redo','Redo2','Redo');
const togglePages=button('pages','PanelLeft','Toggle pages','','toggle-pages');
const toggleStyles=button('styles','SlidersHorizontal','Text styles','','toggle-styles');
const filename='How-to-Build-3D-Website.pdf';
const download=action('download','Download',classic?'Save PDF':studio?'Export PDF':night?'Export':focusMode?'Save PDF':'Download','primary');
const done=action('done','Check','Done','done');
const mark=`<svg class="logo" width="32" height="34" viewBox="0 0 32 34" fill="none">
 <rect x="1" y="1" width="30" height="32" rx="8" fill="currentColor"/>
 <path fill="var(--logo-ink,white)" d="M8 7h11l6 6v1H8zM8 17h16v3H8zm0 6h10v3H8z"/>
 <path d="M19 7v6h6" fill="currentColor" opacity=".5"/></svg>`;
const brand=`<strong class="brand">${mark}<b>${['Edit PDF','Paperkit','Orbit','Folio','Edit PDF'][design-1]}</b></strong>`;
const file=`<span class="filename">${filename}</span>`;
const status=`<span class="status">${icon('CloudCheck',17)} Saved</span>`;
const pageNav=`<div class="pager">${button('prev','ChevronLeft','Previous page')}<span> <b class="current">1</b><em>/</em><span class="total">18</span></span>${button('next','ChevronRight','Next page')}</div>`;
const zoom=`<div class="zoom">${button('out','Minus','Zoom out')}<button data-do="fit" title="Fit page" class="percent">100%</button>${button('in','Plus','Zoom in')}${rule}${button('fit','Maximize','Fit to screen','', '',16)}</div>`;
const title=classic?brand+rule+file:studio?brand+rule+file+status:night?brand+rule+file:focusMode?brand+rule+file:brand+rule+file;
const middle=classic?`<div class="hint">${icon('TextCursorInput',17)} Click text on the page to edit</div>`:
  night?`<nav class="bar">${toolset(tools.slice(0,9))}</nav>`:
  atlas?`<div class="mode">${icon('FilePenLine',16)} Editing ${icon('ChevronDown',14)}</div>`:'';
const end=classic?undo+rule+done:night?undo+rule+download:atlas?status+rule+undo+download:undo+rule+download;
const pagesHeader=`<div class="pages-title"><b>Pages</b><span class="count total">18</span>${button('new','Plus','Add blank page','','small') }${button('pages','X','Close pages','','mobile')}</div>`;
const pageActions=`<div class="page-actions">${button('rotate','RotateCw','Rotate page','','',16)}${button('copy','Copy','Duplicate page','','',16)}${button('deletePage','Trash2','Remove page','','',16)}</div>`;
const pages=`<aside class="pages">${pagesHeader}${classic?pageActions:''}<div class="list"></div>${classic?'':pageActions}</aside>`;
const formatButtons=[['bold','Bold','Bold'],['italic','Italic','Italic'],['underline','Underline','Underline'],['strike','Strikethrough','Strike through']];
const aligns=['Left','Center','Right','Justify'];
const row=(entries,cls)=>`<div class="group ${cls}">${entries.map(([id,ic,name])=>button(id,ic,name,'','',17)).join('')}</div>`;
const typeRow=row(formatButtons,'format');
const alignRow=row(aligns.map(x=>[x.toLowerCase(),'Align'+x,'Align '+x]),'align');
const swatches=['#20242d','#ffffff','#ed3449','#ff9d36','#ffd54e','#7ecea2','#269973','#3283ff','#795cdd','#cd5bbb','#86553b'];
const colors=`<div class="palette">${swatches.map(c=>`<button aria-label="Color ${c}" class="swatch" data-do="color" data-color="${c}" style="background:${c}">${icon('Check',15)}</button>`).join('')}<label class="more-color" title="Custom color"><input type="color" aria-label="Choose text color" class="custom"></label></div>`;
const select=(id,opts)=>`<div class="pick"><select data-field="${id}" aria-label="${id}">${opts.map(([v,t])=>`<option value="${v}">${t}</option>`).join('')}</select>${icon('ChevronDown',15)}</div>`;
const font=select('family',[['Flex','Roboto Flex'],['Arial','Helvetica'],['Georgia','Georgia'],['monospace','Courier']]);
const weight=select('weight',[[300,'Light'],[400,'Regular'],[500,'Medium'],[600,'SemiBold'],[700,'Bold'],[800,'ExtraBold'],[900,'Black']]);
const size=`<div class="step">${button('smaller','Minus','Decrease size','','',13)}<input type="number" min="8" max="88" data-field="size" aria-label="Font size">${button('bigger','Plus','Increase size','','',13)}</div>`;
const section = (label, html, cls='')=>`<section class="${cls}"><h4>${label}</h4>${html}</section>`;
const props=`<div class="props">
  ${section('Font',font)}
  <div class="pair">${section('Style',weight)}${section('Size',size)}</div>
  ${section('Formatting',typeRow,'formats')}
  ${section('Alignment',alignRow,'aligns')}
  ${section('Text color',colors+`<div class="colorCode"><i></i><span></span>${icon('Pipette',15)}</div>`,'colors')}
  ${action('deleteText','Trash2','Delete text','danger')}
</div>`;
const inspector=`<aside class="inspector">
  <div class="inspector-title">${classic?'':icon(night?'SlidersHorizontal':'Type',18)}<b>${night?'Typography':'Text styles'}</b>${button('styles','X','Close text styles','','',17)}</div>
  ${props}
  <div class="inspector-bottom">${classic?`<div class="file-row">${icon('FileText',17)}${file}</div>${download}`:done}</div>
</aside>`;
const extra = studio ? `<nav class="ribbon">${togglePages}${rule}${toolset(tools.slice(0,9),true)}${rule}${zoom}</nav>` : '';
const rail = atlas?`<nav class="rail">${toolset(tools.slice(0,9),true)}</nav>`:'';
const bottom = classic? pageNav : studio? pageNav : night? pageNav+rule+zoom : focusMode?toolset(tools.slice(0,9))+rule+zoom:pageNav;
const vertical = classic?`<div class="vertical">${button('in','Plus','Zoom in')}<input type="range" min="50" max="180" value="100" aria-label="Zoom"><button class="percent" data-do="fit">100%</button>${button('out','Minus','Zoom out')}</div>`:'';
app.innerHTML = `<header><div class="head-left">${togglePages}${title}</div>${middle}<div class="head-right">${end}${toggleStyles}</div></header>
${extra}<div class="workspace">${rail}${pages}
<main><div class="stage"><div class="paper"></div></div>
  <div class="floatbar">${bottom}</div>${vertical}
  ${focusMode?`<div class="floating-nav">${pageNav}</div>`:''}
  ${atlas?`<div class="floating-zoom">${zoom}</div>`:''}
  ${studio?`<div class="left-tools">${toolset(tools.slice(9))}</div>`:''}
  <div class="notice" role="status"></div>
</main>
${inspector}<button class="scrim" data-do="dismiss" aria-label="Close panel"></button></div>
<nav class="mobile-bar">${button('pages','Files','Pages','Pages')}${toolset(tools.slice(2,5),true)}${button('styles','SlidersHorizontal','Styles','Styles')}</nav>`;


// A wireframe ring built from cross-sections of a torus.
function ring(){
  const loops=[];
  for(let i=0;i<68;i++){
    const t=i*Math.PI/34, vertices=[];
    for(let j=0;j<=54;j++){
      const a=j*Math.PI/27,r=92+34*Math.cos(a);
      const x=r*Math.cos(t),y=r*Math.sin(t)*.61+34*Math.sin(a);
      vertices.push((130+x).toFixed(1)+','+(130+y).toFixed(1));
    }
    loops.push(`<polyline points="${vertices.join(' ')}"/>`);
  }
  return `<svg viewBox="0 0 260 260" class="ring" fill="none" stroke="currentColor" stroke-width=".66"><g transform="rotate(-34 130 130)">${loops.join('')}</g></svg>`;
}
const graphic=ring();
const chapters=['Cover','Understanding 3D on the Web','Choosing the Right Tools','The technology stack','Your first scene','Camera and lighting','Materials and textures','Working with models','Animation basics','Mouse interaction','Building a product view','Scrolling through a scene','Designing for mobile','Improving performance','Accessibility','Testing your build','Deployment','Launch checklist'];
const defaults={text:'3D Interactive',family:'Flex',size:42,weight:800,color:'#7ecea2',italic:false,underline:false,strike:false,align:'left',highlight:false};
const initial=chapters.map((title,i)=>({kind:i,turn:0,...defaults,...(i?{text:title,color:'#163e30',size:27}:{})}));
let pagesData=structuredClone(initial), current=0, scale=100, selected=true, tool='edit';
const past=[],future=[];
function snapshot(){return JSON.stringify({pagesData,current})}
function remember(){
  const snap=snapshot();
  if(past.at(-1)!==snap)past.push(snap);
  if(past.length>60)past.shift();
  future.length=0;
}
function restore(from,to){
  if(!from.length)return notice('No more changes');
  to.push(snapshot());
  ({pagesData,current}=JSON.parse(from.pop()));
  render();
}
function headline(p,mini){
  const handles=mini?'':'<i></i>'.repeat(4);
  return `<div class="selection"><div class="headline" spellcheck="false" ${mini?'':'contenteditable="plaintext-only" role="textbox" aria-label="Edit heading"'}>${safe(p.text)}</div>${handles}</div>`;
}
function cover(p,mini){
  const corner=mini?'<div class="mini-ring"></div>':graphic;
  return `<div class="cover sheet">
    <div class="badge">COMPLETE BUILD GUIDE</div><div class="edition">2024 Edition</div>
    ${corner}<div class="circle"></div><div class="circle two"></div>
    <div class="hero"><div class="kicker">FROM ZERO TO LIVE</div>
      <div class="big">How to Build a</div>${headline(p,mini)}<div class="big">Website</div>
      <p>A clear, detailed guide that covers everything you need — the right tools, how 3D scenes work, adding real characters with animations, making the world feel alive, and deploying for free.</p>
      <div class="chips">${['Three.js & WebGL','3D Characters & Animation','Lighting & Materials','Performance','Free Deployment','Mobile Friendly'].map(t=>`<span>${t}</span>`).join('')}</div>
    </div>
    <footer><div><b>Complete Field Guide</b><small>Design · Build · Deploy</small></div><div><b>06</b><small>Chapters</small></div><div><b>30+</b><small>Examples</small></div><div><b>$0</b><small>To start</small></div></footer></div>`;
}
function chapter(p,mini){
  const block=`<p>Every interactive scene starts with a camera, a light and a collection of objects. Start with a single form and experiment with how it responds to the light as you change your point of view.</p>`;
  const cards=`<div class="tiles">${['Scene','Camera','Renderer','Geometry','Material','Lighting'].map((s,i)=>`<div><b>0${i+1}</b><strong>${s}</strong><p>Set the scale and position. Test each change in the browser.</p></div>`).join('')}</div>`;
  const table=`<div class="matrix">${['Element|Purpose|Default','Canvas|Drawing surface|Responsive','Camera|Perspective|75 degrees','Mesh|Visible object|Box','Light|Illumination|Ambient','Renderer|Output|WebGL'].map(s=>'<div>'+s.split('|').map(v=>'<span>'+v+'</span>').join('')+'</div>').join('')}</div>`;
  return `<div class="sheet chapter"><div class="chapter-tag">0${p.kind} &nbsp; / &nbsp; BUILD GUIDE</div>${headline(p,mini)}${block}
    ${p.kind%3===1?'<h2>The building blocks</h2>'+block+'<div class="notes"><div><b>01 · In the browser</b>'+block+'</div><div><b>02 · In the scene</b>'+block+'</div></div>':p.kind%3===2?cards:table}
    <h2>Putting it into practice</h2>${p.kind%3===2?table:block+'<div class="tip"><b>Quick tip</b> &nbsp; Keep the first scene simple. Add detail gradually and test regularly.</div>'}
    <div class="page-foot">COMPLETE BUILD GUIDE <b>${p.kind+1}</b></div></div>`;
}
function sheet(p,mini=false){
  return p.kind===0?cover(p,mini):p.kind<0?`<div class="sheet blank">${headline(p,mini)}</div>`:chapter(p,mini);
}
function paintTitle(node,p){
  Object.assign(node.style,{fontFamily:p.family+',sans-serif',fontWeight:p.weight,fontStyle:p.italic?'italic':'normal',fontSize:(p.size/6)+'cqw',textAlign:p.align,color:p.color,background:p.highlight?'#ffcb4c55':'',textDecoration:[p.underline?'underline':'',p.strike?'line-through':''].join(' ').trim()||'none'});
  node.parentElement.classList.toggle('absent',!p.text);
}
function sync(){
  const p=pagesData[current];
  paintTitle($('.paper .headline'),p);
  const thumb=$('.thumb.chosen .headline');
  if(thumb){thumb.textContent=p.text;paintTitle(thumb,p)}
  $$('[data-field]').forEach(el=>el.value=p[el.dataset.field]);
  $$('.props button').forEach(el=>{
    const id=el.dataset.do;
    el.classList.toggle('active',id==='bold'?p.weight>=700:id==='color'?p.color===el.dataset.color:p.align===id||p[id]===true);
  });
  $('.colorCode span').textContent=p.color.toUpperCase();
  $('.colorCode i').style.background=p.color;
  $('.custom').value=p.color;
  app.classList.toggle('editing',selected);
  $$('.tool').forEach(b=>b.classList.toggle('active',b.dataset.do===tool));
  $('.stage').classList.toggle('grab',tool==='hand');
  $('.paper .headline').contentEditable = ['edit','add'].includes(tool)?'plaintext-only':'false';
  $$('[data-do="undo"]').forEach(el=>el.disabled=!past.length);
  $$('[data-do="redo"]').forEach(el=>el.disabled=!future.length);
}
function resize(){
  const stage=$('.stage'), sheet=$('.paper'), sideways=pagesData[current].turn%2;
  const mobile=matchMedia('(max-width:760px)').matches;
  const maxH=stage.clientHeight-(mobile?86:focusMode?131:atlas?72:105);
  const maxW=stage.clientWidth-(mobile?30:classic?152:132);
  const width=Math.max(100,Math.min(sideways?maxW*.774:maxW,sideways?maxH:maxH*.774))*scale/100;
  sheet.style.width=width+'px';
  sheet.style.transform='rotate('+pagesData[current].turn*90+'deg)';
  $$('.percent').forEach(el=>el.textContent=scale+'%');
  if ($('.vertical input')) $('.vertical input').value=scale;
}
function render(){
  $('.paper').innerHTML=sheet(pagesData[current]);
  $('.list').innerHTML=pagesData.map((p,i)=>`<button data-do="page" data-index="${i}" class="thumb ${i===current?'chosen':''}" aria-label="Page ${i+1}"><div class="mini">${sheet(p,true)}</div><span class="num">${String(i+1).padStart(2,'0')}</span></button>`).join('');
  $$('.mini .headline').forEach((el,i)=>paintTitle(el,pagesData[i]));
  $$('.current').forEach(el=>el.textContent=current+1);
  $$('.total').forEach(el=>el.textContent=pagesData.length);
  $$('[data-do="prev"]').forEach(el=>el.disabled=!current);
  $$('[data-do="next"]').forEach(el=>el.disabled=current===pagesData.length-1);
  $('[data-do="deletePage"]').disabled=pagesData.length<2;
  const headline=$('.paper .headline');
  headline.onfocus=()=>{selected=true;sync()};
  headline.onbeforeinput=e=>{
    if(e.inputType==='insertParagraph') {e.preventDefault();headline.blur();return}
    if(!headline.dataset.started){remember();headline.dataset.started='yes'}
  };
  headline.oninput=()=>{pagesData[current].text=headline.innerText;sync()};
  headline.onblur=()=>delete headline.dataset.started;
  sync();resize();
  $('.stage').scrollTo(0,0);
  $('.thumb.chosen').scrollIntoView({block:'nearest',inline:'nearest'});
}
let clock;
function notice(text){
  const note=$('.notice');
  note.textContent=text;note.classList.add('show');
  clearTimeout(clock);clock=setTimeout(()=>note.classList.remove('show'),2300);
}
function update(key,value){remember();pagesData[current][key]=value;selected=true;sync()}
function dismiss(){app.classList.remove('show-pages','show-styles')}
function toggle(which){
  if(matchMedia('(max-width:760px)').matches){
    const open=app.classList.contains('show-'+which);
    dismiss();
    if(!open)app.classList.add('show-'+which);
  }else{app.classList.toggle('hide-'+which);resize()}
}
app.addEventListener('change',e=>{
  const el=e.target,id=el.dataset.field;
  if(id)update(id,id==='family'?el.value:id==='size'?Math.min(88,Math.max(8,+el.value)):+el.value);
  if(el.matches('.custom')) update('color',el.value);
});
$('.vertical input')?.addEventListener('input',e=>{scale=+e.target.value;resize()});
app.addEventListener('click',e=>{
  const b=e.target.closest('button');
  if(!b)return;
  const id=b.dataset.do,p=pagesData[current];
  if(id==='pages'||id==='styles')return toggle(id);
  if(id==='dismiss')return dismiss();
  if(id==='undo')return restore(past,future);
  if(id==='redo')return restore(future,past);
  if(id==='page'||id==='next'||id==='prev'){
    current=id==='page'?+b.dataset.index:current+(id==='next'?1:-1);
    dismiss();scale=100;selected=true;render();return;
  }
  if(['new','copy','deletePage','rotate'].includes(id)){
    remember();
    if(id==='rotate')p.turn=(p.turn+1)%4;
    if(id==='copy'||id==='new')pagesData.splice(++current,0,id==='copy'?{...p}:{...defaults,kind:-1,text:'',color:'#25382b',turn:0});
    if(id==='deletePage'){pagesData.splice(current,1);current=Math.min(current,pagesData.length-1)}
    render();return;
  }
  if(['in','out','fit'].includes(id)){
    scale=id==='fit'?100:Math.min(180,Math.max(50,scale+(id==='in'?10:-10)));
    resize();return;
  }
  if(id==='color')return update('color',b.dataset.color);
  if(id==='bold')return update('weight',p.weight>=700?400:800);
  if(['italic','underline','strike','highlight'].includes(id))return update(id,!p[id]);
  if(aligns.some(x=>x.toLowerCase()===id))return update('align',id);
  if(id==='smaller'||id==='bigger')return update('size',Math.max(8,Math.min(88,p.size+(id==='smaller'?-1:1))));
  if(id==='deleteText'){update('text','');render();dismiss();return}
  if(id==='done'){selected=false;tool='select';dismiss();sync();notice('Heading updated in this preview');return}
  if(id==='download'){notice('Design preview only · PDF export is in the main editor');return}
  if(['edit','add','select','hand'].includes(id)){
    tool=id;selected=id==='edit'||id==='add';
    if(selected&&!p.text){update('text','New text');render()}
    sync();
    if(selected){$('.paper .headline').focus();if(id==='add')document.execCommand('selectAll')}
    return;
  }
  notice('Design preview · Try editing the heading or changing pages');
});
app.addEventListener('keydown',e=>{if(e.key==='Escape'){dismiss();document.activeElement.blur()}});
const stage=$('.stage');
let grab;
stage.onpointerdown=e=>{
  if(tool!=='hand')return;
  stage.setPointerCapture(e.pointerId);
  grab=[e.clientX+stage.scrollLeft,e.clientY+stage.scrollTop];
};
stage.onpointermove=e=>{if(grab)stage.scrollTo(grab[0]-e.clientX,grab[1]-e.clientY)};
stage.onpointerup=stage.onpointercancel=()=>grab=null;
new ResizeObserver(resize).observe(stage);
render();
