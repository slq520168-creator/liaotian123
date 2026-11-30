const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('anime roles have distinct voices and starters and documented local companion portraits',()=>{
 const roles=vm.runInNewContext(read('roles.js')+'\nORIGINAL_ANIME_ROLES');
 const manifest=JSON.parse(read('assets/role-portraits/anime-original-manifest.json')).assets;
 assert.equal(new Set(roles.map(r=>r.voice)).size,roles.length);
 assert.equal(new Set(roles.map(r=>r.quickReplies.join('|'))).size,roles.length);
 const galleries=roles.filter(r=>r.portraitGallery?.length>1);assert.equal(galleries.length,6);
 for(const r of galleries){const item=manifest.find(x=>x.character===r.id);assert.deepEqual(Array.from(r.portraitGallery),[r.avatar,item.previousPath,...(item.additionalPaths||[])]);assert.equal(r.portraitGallery.length,3);assert.equal(new Set(r.portraitGallery).size,3);for(const p of r.portraitGallery){const b=fs.readFileSync(path.join(root,p));assert.ok(b.length>8000);assert.equal(b.toString('ascii',0,4),'RIFF');assert.equal(b.toString('ascii',8,12),'WEBP');const recorded=manifest.find(x=>x.path===p);if(recorded){const crypto=require('node:crypto');assert.equal(crypto.createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),recorded.gitBlob);}}}
});
test('gallery includes primary portrait, extras and preserves selected path',()=>{
 const ctx=vm.runInNewContext(read('roles.js')+'\nrolePortraitCatalog');assert.deepEqual(Array.from(ctx({avatar:'a',portraitGallery:['a','b','c'],portraitExtras:['c','d']})),['a','b','c','d']);
 assert.match(read('role-discovery.js'),/photoSources\(char\)\.indexOf\(selectedPath\)/);
});
