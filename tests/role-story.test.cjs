const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
function fixture(mutateSeeds){
 const data=new Map();
 const store={getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,String(value))};
 const base=Array.from({length:20},(_,i)=>({id:'legacy_'+i,isPreset:true}));
 const nodes={};
 const doc={addEventListener:()=>{},getElementById:id=>nodes[id]||null,querySelector:()=>null};
 const win={};
 const context={window:win,PRESET_CHARACTERS:base,document:doc,localStorage:store,console,encodeURIComponent,Math,JSON,Date,Event:class{constructor(type){this.type=type;}},activeCharacterId:'jiangwu'};
 vm.createContext(context);
 for(const file of ['role-story-volume-a.js','role-story-volume-b.js','role-photo-collection.js','role-story-cover-catalog.js'])vm.runInContext(read(file),context,{filename:file});
 if(mutateSeeds)mutateSeeds(win.LIAOTIAN_STORY_SEEDS);
 vm.runInContext(read('role-story-engine.js'),context,{filename:'role-story-engine.js'});
 return {context,win,base,nodes,store};
}
test('113 original stories enrich 20 existing 2D characters to 133 without duplicate IDs',()=>{
 const {base,win}=fixture();
 assert.equal(base.length,133);
 assert.equal(win.RoleStory.list(),113);
 assert.equal(new Set(base.map(x=>x.id)).size,133);
 const art=new Set(base.slice(20).map(x=>x.avatar));
 assert.equal(art.size,113,'no repeated portrait/poster source');
 assert.ok(base.slice(20).every(x=>x.age>=23&&x.isPreset&&(x.avatar.startsWith('assets/role-portraits/stories/')||x.avatar.startsWith('assets/role-portraits/originals/')||/^assets\/role-portraits\/intl-[a-z0-9]+\.webp$/.test(x.avatar)||x.illustratedFullBody===true&&x.avatar.startsWith('https://raw.githubusercontent.com/SpriteCook/spritecook-free-game-assets/cd0db67d6f849c8d84e406a436aac76b733a7dba/examples/detailed-characters-anime/'))));
 assert.ok(base.slice(20).every(x=>!x.background.includes('核心线索：')&&!x.personality.includes('目标：')),'opening prompt must not spoil later evidence or sacrifices');
 assert.ok(['悬疑','惊魂','民俗','科幻','言情','都市','动漫','古风','奇幻','冒险'].every(c=>base.some(x=>x.category===c)));
 for(const char of base.slice(20)){const p=win.RoleStory.description(char.id);assert.equal(p.chapterCount,6);assert.equal(p.choices.length,2);assert.ok(p.text.length>30);assert.ok(win.RoleStory.contextFor(char.id).includes(char.name));}
});
test('choices are consumed by the real send path; six chapters persist and can lead to different endings',()=>{
 const {context,win,nodes,store}=fixture();
 const input={value:'',dispatchEvent:()=>{send.disabled=false;}};
 const send={disabled:true,click:()=>{const before=win.RoleStory.readState(context.activeCharacterId).chapter;assert.equal(win.RoleStory.commitPending(context.activeCharacterId,input.value,''),false);assert.equal(win.RoleStory.readState(context.activeCharacterId).chapter,before);assert.equal(win.RoleStory.commitPending(context.activeCharacterId,input.value,'实际模型回复'),true);assert.equal(win.RoleStory.commitPending(context.activeCharacterId,input.value,'重复回复'),false);send.disabled=true;input.value='';}};
 nodes.userInput=input;nodes.sendBtn=send;
 assert.equal(win.RoleStory.description('jiangwu').chapter,0);
 assert.doesNotMatch(win.RoleStory.contextFor('jiangwu'),/旧楼的匿名守护者/,'secret must not be disclosed before the reveal');
 for(let i=0;i<6;i++){assert.equal(win.RoleStory.choose('jiangwu',0),true);assert.equal(win.RoleStory.description('jiangwu').chapter,i+1);}
 assert.equal(win.RoleStory.description('jiangwu').ending,'truth');
 assert.equal(win.RoleStory.description('jiangwu').choices.length,0);
 assert.equal(JSON.parse(store.getItem('liaotian_story_progress_v1')).jiangwu.route.length,6);
 context.activeCharacterId='muyue';
 for(let i=0;i<6;i++)assert.equal(win.RoleStory.choose('muyue',1),true);
 assert.equal(win.RoleStory.description('muyue').ending,'bond');
 context.activeCharacterId='nanxue';
 for(let i=0;i<6;i++)assert.equal(win.RoleStory.choose('nanxue',i%2),true);
 assert.equal(win.RoleStory.description('nanxue').ending,'open');
 const before=win.RoleStory.description('jiangwu').chapter;
 assert.equal(win.RoleStory.choose('jiangwu',0),false);
 assert.equal(win.RoleStory.description('jiangwu').chapter,before);
 assert.match(read('app.js'),/RoleStory\?\.commitPending/);
 assert.match(read('app.js'),/RoleStory\?\.contextFor/);
 assert.match(read('config/app.js'),/RoleCatalogPolicy/);
});
test('only trusted preset story SVG data URIs may be displayed as chat avatars',()=>{
 const app=read('app.js');
 assert.match(app,/char\.isPreset&&char\.avatarIsStoryPoster&&char\.avatar===src/);
 assert.match(app,/startsWith\('data:image\/svg\+xml;charset=utf-8,'\)/);
 assert.doesNotMatch(app,/return src;\s*\/\/ unsafe SVG/);
});
test('no new server polling, database jobs or fake AI bot responses for story progression',()=>{
 const engine=read('role-story-engine.js'),index=read('index.html'),build=read('scripts/build-cloudflare.mjs');
 assert.doesNotMatch(engine,/setInterval|onSnapshot|supabase|indexedDB/);
 assert.match(engine,/localStorage\.setItem\(stateKey/);
 for(const filename of ['role-story-volume-a.js','role-story-volume-b.js','role-photo-collection.js','role-story-cover-catalog.js','role-story-engine.js','role-story.css']){
   assert.ok(index.includes(filename),'index misses '+filename);
   assert.ok(build.includes("'"+filename+"'"),'build misses '+filename);
 }
 assert.match(read('role-discovery.js'),/data-role-filter/);
 assert.match(index,/data-role-filter="惊魂"/);
 assert.match(index,/data-role-filter="民俗"/);
 assert.match(index,/data-role-filter="言情"/);
 assert.match(index,/data-role-filter="动漫"/);
});

test('no procedural SVG people and all 88 original story personas have independently hosted pictures',()=>{
 const engine=read('role-story-engine.js'),cover=read('role-story-cover-catalog.js');
 const ctx={window:{}};
 vm.runInNewContext(cover,ctx);
 const assets=ctx.window.LIAOTIAN_STORY_COVERS;
 assert.equal(Object.keys(assets).length,88);
 assert.equal(new Set(Object.values(assets)).size,88);
 assert.ok(Object.entries(assets).every(([id,local])=>local==='assets/role-portraits/stories/'+id+'.webp'));
 assert.doesNotMatch(engine,/function poster\(|data:image\/svg\+xml/);
 assert.match(engine,/seed\.avatar\|\|coverFor\(seed\)/);
 assert.doesNotMatch(cover,/https:\/\/images\.pexels\.com/);
});
test('source provenance is complete, image identities unique and matches locally served roles',()=>{
 const audit=JSON.parse(read('assets/role-portraits/story-source-audit.json'));
 const ctx={window:{}};vm.runInNewContext(read('role-story-cover-catalog.js'),ctx);
 const pictures=ctx.window.LIAOTIAN_STORY_COVERS;
 assert.equal(Object.keys(audit.roles).length,88);
 const sourceIds=[];
 for(const [id,record] of Object.entries(audit.roles)){
   assert.ok(pictures[id],id+' must have a real cover');
   assert.equal(record.localFile,pictures[id]);
   assert.match(record.source,/^https:\/\/www\.pexels\.com\/photo\/\d+\/$/);
   assert.match(record.imageId,/^\d+$/);
   sourceIds.push(record.imageId);
 }
 assert.equal(new Set(sourceIds).size,88);
 for(const id of ['miya','ayana','yinxuan','huajin','muyao','qingshu','weiguang','qiyun','fusu','yinling'])assert.ok(audit.roles[id]?.localFile===pictures[id]);
});

test('all 88 story covers exist as independent real local WebP images',()=>{
 const ctx={window:{}};
 vm.runInNewContext(read('role-story-cover-catalog.js'),ctx);
 const covers=ctx.window.LIAOTIAN_STORY_COVERS;
 assert.equal(Object.keys(covers).length,88);
 const crypto=require('node:crypto'),sha=new Set();
 for(const [id,filename] of Object.entries(covers)){
   assert.ok(filename.startsWith('assets/role-portraits/stories/'));
   assert.ok(filename.endsWith('/'+id+'.webp'));
   const bytes=fs.readFileSync(path.join(root,filename));
   assert.ok(bytes.length>8000,id+' should be a real image');
   assert.equal(bytes.toString('ascii',0,4),'RIFF');
   assert.equal(bytes.toString('ascii',8,12),'WEBP');
   sha.add(crypto.createHash('sha256').update(bytes).digest('hex'));
 }
 assert.equal(sha.size,88,'every role must show a different source image');
 const audit=JSON.parse(read('assets/role-portraits/story-source-audit.json'));
 assert.equal(Object.keys(audit.roles).length,88);
});

test('five additional fantasy personas have independent greetings, art references and six-branch-story progression',()=>{const {base,win}=fixture();const ids=["aurelia_guard","lyra_wood","nereus_tide","cassian_nocturne","mira_hunt"];const extra=base.filter(x=>ids.includes(x.id));assert.equal(extra.length,5);assert.equal(new Set(extra.map(x=>x.greeting)).size,5);assert.equal(new Set(extra.map(x=>x.avatar)).size,5);for(const role of extra){assert.ok(role.age>=23);assert.equal(role.illustratedFullBody,true);assert.equal(win.RoleStory.description(role.id).chapterCount,6);}});

test('four original illustrated personas have three verified local portraits and independent six-chapter stories',()=>{const {base,win}=fixture();const ids=["neon_rina","jazz_zelia","city_selene","stage_rose"];const images=new Set();for(const id of ids){const char=base.find(x=>x.id===id);assert.ok(char);assert.equal(char.category,'动漫');assert.ok(char.age>=25);assert.equal(char.portraitGallery.length,3);assert.equal(char.avatar,char.portraitGallery[0]);assert.equal(win.RoleStory.description(id).chapterCount,6);for(const f of char.portraitGallery){const bytes=fs.readFileSync(path.join(root,f));assert.ok(bytes.length>8000);assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.toString('ascii',8,12),'WEBP');images.add(f);}}assert.equal(images.size,12);});

test('failed choice does not advance and exact saved choice can complete after retry without skipping chapters',()=>{const {win,nodes,store}=fixture();const input={value:'',dispatchEvent:()=>{send.disabled=false;}};let saved='';const send={disabled:true,click:()=>{saved=input.value;input.value='';send.disabled=true;}};nodes.userInput=input;nodes.sendBtn=send;assert.equal(win.RoleStory.choose('jiangwu',0),true);assert.equal(win.RoleStory.description('jiangwu').chapter,0);assert.equal(win.RoleStory.commitPending('jiangwu',saved,' '),false);assert.equal(win.RoleStory.commitPending('jiangwu',saved,'实际回复'),true);assert.equal(win.RoleStory.description('jiangwu').chapter,1);assert.equal(win.RoleStory.commitPending('jiangwu',saved,'重复'),false);assert.equal(win.RoleStory.recoverUnanswered('jiangwu','无关消息'),false);assert.equal(win.RoleStory.recoverUnanswered('jiangwu',saved),true);assert.equal(win.RoleStory.description('jiangwu').chapter,0);assert.equal(win.RoleStory.recoverUnanswered('jiangwu',saved),false);});


test('story portrait gallery retains five distinct images including cover, with no duplicate slots',()=>{
 const {base}=fixture(seeds=>{const role=seeds.find(s=>s.id==='neon_rina');const primary=role.avatar;role.portraitGallery=[primary,primary,'assets/role-portraits/originals/test-second.webp','assets/role-portraits/originals/test-third.webp','assets/role-portraits/originals/test-fourth.webp','assets/role-portraits/originals/test-fifth.webp','assets/role-portraits/originals/test-sixth.webp'];});
 const role=base.find(r=>r.id==='neon_rina');assert.equal(role.portraitGallery.length,5);assert.equal(role.portraitGallery[0],role.avatar);assert.equal(new Set(role.portraitGallery).size,5);assert.match(role.portraitGallery[4],/test-fifth/);
});
