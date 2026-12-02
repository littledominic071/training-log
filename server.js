'use strict';
// Training Log Social: zero-dependency Node server (node:http + node:sqlite). Needs Node >= 22.13.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{DatabaseSync}=require('node:sqlite');
const E=process.env,PORT=+E.PORT||3000,DATA=E.DATA_DIR||path.join(__dirname,'data'),OPEN=E.ALLOW_REGISTRATION!=='false',INVITE=E.INVITE_CODE||'',SECURE=E.COOKIE_SECURE==='true',PROXY=E.TRUST_PROXY==='true',MAXB=12e6,PUB=path.join(__dirname,'public'),PH=path.join(DATA,'photos');
fs.mkdirSync(PH,{recursive:true});
if(process.getuid&&process.getuid()===0){const U=E.PUID===undefined?99:+E.PUID,G=E.PGID===undefined?100:+E.PGID;if(U>0){const own=p=>{try{fs.chownSync(p,U,G);if(fs.statSync(p).isDirectory())for(const f of fs.readdirSync(p))own(path.join(p,f))}catch(e){}};own(DATA);process.setgid(G);process.setuid(U)}}
const db=new DatabaseSync(path.join(DATA,'trainlog.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,username TEXT UNIQUE COLLATE NOCASE,display TEXT,hash TEXT,salt TEXT,created INTEGER,is_admin INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER,exp INTEGER);
CREATE TABLE IF NOT EXISTS blobs(user_id INTEGER,k TEXT,v TEXT,PRIMARY KEY(user_id,k));
CREATE TABLE IF NOT EXISTS follows(a INTEGER,b INTEGER,ts INTEGER,PRIMARY KEY(a,b));
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY,user_id INTEGER,ts INTEGER,log_id TEXT,body TEXT,vis TEXT DEFAULT 'followers',UNIQUE(user_id,log_id));
CREATE TABLE IF NOT EXISTS kudos(post_id INTEGER,user_id INTEGER,PRIMARY KEY(post_id,user_id));
CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY,post_id INTEGER,user_id INTEGER,ts INTEGER,text TEXT);
CREATE TABLE IF NOT EXISTS blocks(a INTEGER,b INTEGER,PRIMARY KEY(a,b));
CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY,user_id INTEGER,mime TEXT,ts INTEGER,kind TEXT,post_id INTEGER);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY,a INTEGER,b INTEGER,ts INTEGER,text TEXT,seen INTEGER DEFAULT 0);`);
for(const[t,c,d]of[['users','is_private','INTEGER DEFAULT 0'],['users','bio',"TEXT DEFAULT ''"],['users','avatar','TEXT'],['follows','status',"TEXT DEFAULT 'accepted'"]])if(!db.prepare(`PRAGMA table_info(${t})`).all().some(r=>r.name===c))db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`);
const all=(s,...a)=>db.prepare(s).all(...a),one=(s,...a)=>db.prepare(s).get(...a),run=(s,...a)=>db.prepare(s).run(...a);
const now=()=>Date.now(),rnd=n=>crypto.randomBytes(n).toString('hex'),hash=(p,s)=>crypto.scryptSync(p,s,64).toString('hex');
const send=(res,c,o,h={})=>{res.writeHead(c,{'Content-Type':'application/json','Cache-Control':'no-store',...h});res.end(JSON.stringify(o))},bad=(res,c,m)=>send(res,c,{error:m});
const readRaw=(req,lim)=>new Promise((ok,no)=>{let n=0;const c=[];req.on('data',d=>{n+=d.length;if(n>lim){no(new Error('Too large'));req.destroy()}else c.push(d)});req.on('end',()=>ok(Buffer.concat(c)));req.on('error',no)});
const readBody=async req=>{const b=await readRaw(req,MAXB);try{return b.length?JSON.parse(b):{}}catch(e){throw new Error('Bad JSON')}};
const cookies=req=>Object.fromEntries((req.headers.cookie||'').split(/;\s*/).filter(Boolean).map(s=>{const i=s.indexOf('=');return[s.slice(0,i),decodeURIComponent(s.slice(i+1))]}));
const authed=req=>{const t=cookies(req).tl;return t&&one('SELECT u.id,u.username,u.display,u.is_admin FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.exp>?',t,now())||null};
const tries=new Map(),ipOf=req=>(PROXY&&req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress;
const limited=ip=>{const t=now(),a=(tries.get(ip)||[]).filter(x=>t-x<6e5);tries.set(ip,a);return a.length>=10};
const cookie=t=>`tl=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30*86400}${SECURE?'; Secure':''}`;
const session=uid=>{const t=rnd(32);run('INSERT INTO sessions VALUES(?,?,?)',t,uid,now()+30*864e5);return t};
const UC='id,username,display,avatar,is_private',me=id=>one('SELECT id,username,display,bio,is_private,avatar FROM users WHERE id=?',id);
const fol=(a,b)=>!!one("SELECT 1 x FROM follows WHERE a=? AND b=? AND status='accepted'",a,b),pend=(a,b)=>!!one("SELECT 1 x FROM follows WHERE a=? AND b=? AND status='pending'",a,b),blk=(a,b)=>!!one('SELECT 1 x FROM blocks WHERE a=? AND b=?',a,b),blocked=(a,b)=>blk(a,b)||blk(b,a);
const canSee=(u,p)=>{if(p.user_id===u.id)return true;if(blocked(u.id,p.user_id))return false;const o=one('SELECT is_private FROM users WHERE id=?',p.user_id);return fol(u.id,p.user_id)||(!o.is_private&&p.vis==='public')};
const flags=(u,rows)=>rows.map(r=>({...r,following:fol(u.id,r.id),requested:pend(u.id,r.id),follows_me:fol(r.id,u.id)}));
const POST_SQL=`SELECT p.id,p.user_id,p.ts,p.vis,p.body,us.username,us.display,us.avatar,(SELECT COUNT(*) FROM kudos k WHERE k.post_id=p.id) kc,(SELECT COUNT(*) FROM kudos k WHERE k.post_id=p.id AND k.user_id=?) mine,(SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) cc FROM posts p JOIN users us ON us.id=p.user_id`;
const shape=r=>({...r,mine:!!r.mine,b:JSON.parse(r.body),body:undefined}),NOBLK=' AND p.user_id NOT IN(SELECT b FROM blocks WHERE a=? UNION SELECT a FROM blocks WHERE b=?)';
const rmPhoto=p=>{try{fs.unlinkSync(path.join(PH,p.id))}catch(e){}run('DELETE FROM photos WHERE id=?',p.id)};
const sniff=b=>b.length<12?null:b[0]===0xFF&&b[1]===0xD8&&b[2]===0xFF?'image/jpeg':b.subarray(0,4).equals(Buffer.from([0x89,0x50,0x4E,0x47]))?'image/png':b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP'?'image/webp':null;
function delPost(id){all('SELECT * FROM photos WHERE post_id=?',id).forEach(rmPhoto);run('DELETE FROM kudos WHERE post_id=?',id);run('DELETE FROM comments WHERE post_id=?',id);run('DELETE FROM posts WHERE id=?',id)}
function delUser(id){all('SELECT id FROM posts WHERE user_id=?',id).forEach(p=>delPost(p.id));all('SELECT * FROM photos WHERE user_id=?',id).forEach(rmPhoto);for(const s of['DELETE FROM sessions WHERE user_id=?','DELETE FROM blobs WHERE user_id=?','DELETE FROM follows WHERE a=? OR b=?','DELETE FROM blocks WHERE a=? OR b=?','DELETE FROM kudos WHERE user_id=?','DELETE FROM comments WHERE user_id=?','DELETE FROM messages WHERE a=? OR b=?','DELETE FROM users WHERE id=?'])run(s,...(s.includes(' OR ')?[id,id]:[id]))}
const routes=[],R=(m,re,fn,open,raw)=>routes.push([m,new RegExp('^/api'+re+'$'),fn,open,raw]),U_=/[A-Za-z0-9_]+/.source;
R('GET','/config',(q,s)=>send(s,200,{registration:OPEN,invite:!!INVITE}),1);
R('POST','/register',(q,s,u,m,b)=>{if(!OPEN)return bad(s,403,'Registration is closed');const ip=ipOf(q);if(limited(ip))return bad(s,429,'Too many attempts');tries.get(ip).push(now());
 if(INVITE&&b.invite!==INVITE)return bad(s,403,'Invalid invite code');const n=String(b.username||'').trim();if(!/^[A-Za-z0-9_]{3,24}$/.test(n))return bad(s,400,'Username: 3-24 letters, numbers or _');if(String(b.password||'').length<8)return bad(s,400,'Password must be at least 8 characters');
 if(one('SELECT 1 x FROM users WHERE username=?',n))return bad(s,409,'Username taken');const salt=rnd(16),first=!one('SELECT 1 x FROM users');
 const id=Number(run('INSERT INTO users(username,display,hash,salt,created,is_admin) VALUES(?,?,?,?,?,?)',n,String(b.display||n).slice(0,40),hash(b.password,salt),salt,now(),first?1:0).lastInsertRowid);send(s,200,me(id),{'Set-Cookie':cookie(session(id))})},1);
R('POST','/login',(q,s,u,m,b)=>{const ip=ipOf(q);if(limited(ip))return bad(s,429,'Too many attempts, try later');const r=one('SELECT * FROM users WHERE username=?',String(b.username||''));
 const ok=r&&crypto.timingSafeEqual(Buffer.from(hash(String(b.password||''),r.salt),'hex'),Buffer.from(r.hash,'hex'));if(!ok){tries.get(ip).push(now());return bad(s,401,'Wrong username or password')}send(s,200,me(r.id),{'Set-Cookie':cookie(session(r.id))})},1);
R('POST','/logout',(q,s)=>{const t=cookies(q).tl;if(t)run('DELETE FROM sessions WHERE token=?',t);send(s,200,{ok:1},{'Set-Cookie':'tl=; Path=/; Max-Age=0'})},1);
R('GET','/me',(q,s,u)=>send(s,200,me(u.id)));
R('DELETE','/me',(q,s,u,m,b)=>{const r=one('SELECT * FROM users WHERE id=?',u.id);if(!crypto.timingSafeEqual(Buffer.from(hash(String(b.password||''),r.salt),'hex'),Buffer.from(r.hash,'hex')))return bad(s,401,'Wrong password');delUser(u.id);send(s,200,{ok:1},{'Set-Cookie':'tl=; Path=/; Max-Age=0'})});
R('PUT','/profile',(q,s,u,m,b)=>{const o=me(u.id);let av=o.avatar;if(b.avatar!==undefined){const p=b.avatar&&one("SELECT * FROM photos WHERE id=? AND user_id=? AND kind='avatar'",b.avatar,u.id);if(b.avatar&&!p)return bad(s,400,'Bad avatar');if(o.avatar&&o.avatar!==b.avatar){const old=one('SELECT * FROM photos WHERE id=?',o.avatar);if(old)rmPhoto(old)}av=b.avatar||null}
 run('UPDATE users SET display=?,bio=?,is_private=?,avatar=? WHERE id=?',String(b.display??o.display).trim().slice(0,40)||o.username,String(b.bio??o.bio).slice(0,200),b.private===undefined?o.is_private:(b.private?1:0),av,u.id);send(s,200,me(u.id))});
R('GET','/data',(q,s,u)=>send(s,200,{json:(one('SELECT v FROM blobs WHERE user_id=? AND k=?',u.id,'data')||{}).v||null}));
R('PUT','/data',(q,s,u,m,b)=>{if(typeof b.json!=='string')return bad(s,400,'json required');run('INSERT OR REPLACE INTO blobs VALUES(?,?,?)',u.id,'data',b.json);send(s,200,{ok:1})});
R('GET','/track/([a-z0-9_]{1,24})',(q,s,u,m)=>send(s,200,{json:(one('SELECT v FROM blobs WHERE user_id=? AND k=?',u.id,'tr:'+m[1])||{}).v||null}));
R('PUT','/track/([a-z0-9_]{1,24})',(q,s,u,m,b)=>{if(typeof b.json!=='string')return bad(s,400,'json required');run('INSERT OR REPLACE INTO blobs VALUES(?,?,?)',u.id,'tr:'+m[1],b.json);send(s,200,{ok:1})});
R('DELETE','/track/([a-z0-9_]{1,24})',(q,s,u,m)=>{run('DELETE FROM blobs WHERE user_id=? AND k=?',u.id,'tr:'+m[1]);send(s,200,{ok:1})});
// people
R('GET','/users',(q,s,u)=>{const t=new URL(q.url,'http://x').searchParams.get('q')||'';if(t.length<2)return send(s,200,{users:[]});const l='%'+t.replace(/[%_]/g,'')+'%';send(s,200,{users:flags(u,all(`SELECT ${UC} FROM users WHERE id!=? AND (username LIKE ? OR display LIKE ?) AND id NOT IN(SELECT b FROM blocks WHERE a=? UNION SELECT a FROM blocks WHERE b=?) LIMIT 20`,u.id,l,l,u.id,u.id))})});
R('GET','/friends',(q,s,u)=>send(s,200,{following:flags(u,all(`SELECT us.id,us.username,us.display,us.avatar,us.is_private FROM follows f JOIN users us ON us.id=f.b WHERE f.a=? AND f.status='accepted' ORDER BY us.username`,u.id)),followers:flags(u,all(`SELECT us.id,us.username,us.display,us.avatar,us.is_private FROM follows f JOIN users us ON us.id=f.a WHERE f.b=? AND f.status='accepted' ORDER BY us.username`,u.id))}));
R('POST',`/follow/(${U_})`,(q,s,u,m)=>{const t=one('SELECT id,is_private FROM users WHERE username=?',m[1]);if(!t||t.id===u.id)return bad(s,404,'No such user');if(blocked(u.id,t.id))return bad(s,403,'Not allowed');run('INSERT OR IGNORE INTO follows(a,b,ts,status) VALUES(?,?,?,?)',u.id,t.id,now(),t.is_private?'pending':'accepted');send(s,200,{status:one('SELECT status FROM follows WHERE a=? AND b=?',u.id,t.id).status})});
R('DELETE',`/follow/(${U_})`,(q,s,u,m)=>{const t=one('SELECT id FROM users WHERE username=?',m[1]);if(t)run('DELETE FROM follows WHERE a=? AND b=?',u.id,t.id);send(s,200,{ok:1})});
R('DELETE',`/followers/(${U_})`,(q,s,u,m)=>{const t=one('SELECT id FROM users WHERE username=?',m[1]);if(t)run('DELETE FROM follows WHERE a=? AND b=?',t.id,u.id);send(s,200,{ok:1})});
R('GET','/requests',(q,s,u)=>send(s,200,{users:all(`SELECT us.id,us.username,us.display,us.avatar,us.is_private FROM follows f JOIN users us ON us.id=f.a WHERE f.b=? AND f.status='pending' ORDER BY f.ts`,u.id)}));
R('POST',`/requests/(${U_})`,(q,s,u,m,b)=>{const t=one('SELECT id FROM users WHERE username=?',m[1]);if(!t)return bad(s,404,'No such user');b.accept?run("UPDATE follows SET status='accepted' WHERE a=? AND b=? AND status='pending'",t.id,u.id):run("DELETE FROM follows WHERE a=? AND b=? AND status='pending'",t.id,u.id);send(s,200,{ok:1})});
R('GET','/blocks',(q,s,u)=>send(s,200,{users:all(`SELECT us.id,us.username,us.display,us.avatar FROM blocks k JOIN users us ON us.id=k.b WHERE k.a=?`,u.id)}));
R('POST',`/block/(${U_})`,(q,s,u,m)=>{const t=one('SELECT id FROM users WHERE username=?',m[1]);if(!t||t.id===u.id)return bad(s,404,'No such user');run('INSERT OR IGNORE INTO blocks VALUES(?,?)',u.id,t.id);run('DELETE FROM follows WHERE (a=? AND b=?) OR (a=? AND b=?)',u.id,t.id,t.id,u.id);send(s,200,{ok:1})});
R('DELETE',`/block/(${U_})`,(q,s,u,m)=>{const t=one('SELECT id FROM users WHERE username=?',m[1]);if(t)run('DELETE FROM blocks WHERE a=? AND b=?',u.id,t.id);send(s,200,{ok:1})});
R('GET',`/profile/(${U_})`,(q,s,u,m)=>{const t=one('SELECT id,username,display,bio,avatar,is_private FROM users WHERE username=?',m[1]);if(!t||blk(t.id,u.id))return bad(s,404,'No such user');const self=t.id===u.id,f=fol(u.id,t.id),canView=self||!t.is_private||f;
 const posts=canView?all(POST_SQL+' WHERE p.user_id=? ORDER BY p.ts DESC LIMIT 40',u.id,t.id).filter(p=>self||f||p.vis==='public').map(shape):[];
 send(s,200,{user:t,canView,posts,following:f,requested:pend(u.id,t.id),follows_me:fol(t.id,u.id),blocked:blk(u.id,t.id),counts:{posts:canView?one('SELECT COUNT(*) c FROM posts WHERE user_id=?',t.id).c:0,followers:one("SELECT COUNT(*) c FROM follows WHERE b=? AND status='accepted'",t.id).c,following:one("SELECT COUNT(*) c FROM follows WHERE a=? AND status='accepted'",t.id).c}})});
// posts
R('GET','/feed',(q,s,u)=>{const sp=new URL(q.url,'http://x').searchParams,bef=+sp.get('before')||9e15,rows=sp.get('scope')==='discover'?all(POST_SQL+` WHERE p.vis='public' AND us.is_private=0 AND p.ts<?`+NOBLK+' ORDER BY p.ts DESC LIMIT 30',u.id,bef,u.id,u.id):all(POST_SQL+` WHERE (p.user_id=? OR p.user_id IN(SELECT b FROM follows WHERE a=? AND status='accepted')) AND p.ts<?`+NOBLK+' ORDER BY p.ts DESC LIMIT 30',u.id,u.id,u.id,bef,u.id,u.id);send(s,200,{posts:rows.map(shape)})});
R('POST','/posts',(q,s,u,m,b)=>{const bd=b.body||{},ph=Array.isArray(bd.photos)?bd.photos.slice(0,4):undefined;if(!b.log_id||JSON.stringify(bd).length>30000)return bad(s,400,'Invalid post');const vis=b.vis==='public'?'public':'followers',lid=String(b.log_id).slice(0,40);
 let ex=one('SELECT id,body FROM posts WHERE user_id=? AND log_id=?',u.id,lid);if(ph===undefined&&ex){try{bd.photos=JSON.parse(ex.body).photos||[]}catch(e){}}
 if(ph){for(const i of ph){const p=one("SELECT * FROM photos WHERE id=? AND user_id=? AND kind='post'",i,u.id);if(!p||(p.post_id&&(!ex||p.post_id!==ex.id)))return bad(s,400,'Bad photo')}bd.photos=ph}else if(!bd.photos)bd.photos=[];
 run('INSERT INTO posts(user_id,ts,log_id,body,vis) VALUES(?,?,?,?,?) ON CONFLICT(user_id,log_id) DO UPDATE SET body=excluded.body,vis=excluded.vis',u.id,now(),lid,JSON.stringify(bd),vis);ex=one('SELECT id FROM posts WHERE user_id=? AND log_id=?',u.id,lid);
 all('SELECT * FROM photos WHERE post_id=?',ex.id).filter(p=>!bd.photos.includes(p.id)).forEach(rmPhoto);bd.photos.forEach(i=>run('UPDATE photos SET post_id=? WHERE id=?',ex.id,i));send(s,200,{ok:1})});
R('DELETE','/posts/(\\d+)',(q,s,u,m)=>{const p=one('SELECT * FROM posts WHERE id=?',m[1]);if(!p||p.user_id!==u.id)return bad(s,404,'Not found');delPost(p.id);send(s,200,{ok:1})});
const post=(u,id)=>{const p=one('SELECT * FROM posts WHERE id=?',id);return p&&canSee(u,p)?p:null};
R('POST','/posts/(\\d+)/kudos',(q,s,u,m)=>{const p=post(u,m[1]);if(!p)return bad(s,404,'Not found');const had=one('SELECT 1 x FROM kudos WHERE post_id=? AND user_id=?',p.id,u.id);had?run('DELETE FROM kudos WHERE post_id=? AND user_id=?',p.id,u.id):run('INSERT INTO kudos VALUES(?,?)',p.id,u.id);send(s,200,{mine:!had,kc:one('SELECT COUNT(*) c FROM kudos WHERE post_id=?',p.id).c})});
R('GET','/posts/(\\d+)/comments',(q,s,u,m)=>{const p=post(u,m[1]);if(!p)return bad(s,404,'Not found');send(s,200,{owner:p.user_id,comments:all('SELECT c.id,c.user_id,c.ts,c.text,us.username,us.display,us.avatar FROM comments c JOIN users us ON us.id=c.user_id WHERE c.post_id=? ORDER BY c.ts',p.id)})});
R('POST','/posts/(\\d+)/comments',(q,s,u,m,b)=>{const p=post(u,m[1]),t=String(b.text||'').trim().slice(0,500);if(!p||!t)return bad(s,400,'Invalid');run('INSERT INTO comments(post_id,user_id,ts,text) VALUES(?,?,?,?)',p.id,u.id,now(),t);send(s,200,{ok:1})});
R('DELETE','/comments/(\\d+)',(q,s,u,m)=>{const c=one('SELECT c.*,p.user_id owner FROM comments c JOIN posts p ON p.id=c.post_id WHERE c.id=?',m[1]);if(!c||(c.user_id!==u.id&&c.owner!==u.id))return bad(s,404,'Not found');run('DELETE FROM comments WHERE id=?',c.id);send(s,200,{ok:1})});
R('GET','/leaderboard',(q,s,u)=>{const ids=[u.id,...all("SELECT b FROM follows WHERE a=? AND status='accepted'",u.id).map(r=>r.b)],rows=all(`SELECT p.user_id,p.body,us.username,us.display FROM posts p JOIN users us ON us.id=p.user_id WHERE p.user_id IN(${ids.map(()=>'?').join(',')}) AND p.ts>?`,...ids,now()-7*864e5),agg={};
 rows.forEach(r=>{let b={};try{b=JSON.parse(r.body)}catch(e){}const a=agg[r.user_id]=agg[r.user_id]||{username:r.username,display:r.display,km:0,secs:0,sessions:0};a.km+=+b.km||0;a.secs+=+b.dur||0;a.sessions++});send(s,200,{rows:Object.values(agg).sort((a,b)=>b.km-a.km||b.sessions-a.sessions)})});
// photos
R('POST','/photos',(q,s,u,m,b)=>{const mime=sniff(b);if(!mime)return bad(s,400,'Unsupported image');if(one('SELECT COUNT(*) c FROM photos WHERE user_id=?',u.id).c>=500)return bad(s,429,'Photo limit reached');const id=rnd(12),kind=new URL(q.url,'http://x').searchParams.get('kind')==='avatar'?'avatar':'post';fs.writeFileSync(path.join(PH,id),b);run('INSERT INTO photos(id,user_id,mime,ts,kind) VALUES(?,?,?,?,?)',id,u.id,mime,now(),kind);send(s,200,{id})},0,1);
R('GET','/photos/([a-f0-9]{24})',(q,s,u,m)=>{const p=one('SELECT * FROM photos WHERE id=?',m[1]);if(!p)return bad(s,404,'Not found');let ok=p.user_id===u.id||(p.kind==='avatar'&&!blocked(u.id,p.user_id));if(!ok&&p.post_id){const po=one('SELECT * FROM posts WHERE id=?',p.post_id);ok=!!po&&canSee(u,po)}if(!ok)return bad(s,404,'Not found');
 fs.readFile(path.join(PH,p.id),(e,d)=>{if(e)return bad(s,404,'Not found');s.writeHead(200,{'Content-Type':p.mime,'Cache-Control':'private, max-age=86400','Content-Length':d.length});s.end(d)})});
// direct messages
const canDM=(a,b)=>!blocked(a,b)&&(fol(a,b)||fol(b,a));
R('GET','/summary',(q,s,u)=>send(s,200,{dm:one('SELECT COUNT(*) c FROM messages WHERE b=? AND seen=0',u.id).c,req:one("SELECT COUNT(*) c FROM follows WHERE b=? AND status='pending'",u.id).c}));
R('GET','/dm',(q,s,u)=>send(s,200,{convos:all(`SELECT m.id,m.a,m.ts,m.text,us.username,us.display,us.avatar,(SELECT COUNT(*) FROM messages x WHERE x.a=us.id AND x.b=? AND x.seen=0) unread FROM messages m JOIN users us ON us.id=CASE WHEN m.a=? THEN m.b ELSE m.a END WHERE m.id IN(SELECT MAX(id) FROM messages WHERE a=? OR b=? GROUP BY CASE WHEN a=? THEN b ELSE a END) AND us.id NOT IN(SELECT b FROM blocks WHERE a=? UNION SELECT a FROM blocks WHERE b=?) ORDER BY m.id DESC`,u.id,u.id,u.id,u.id,u.id,u.id,u.id)}));
R('GET',`/dm/(${U_})`,(q,s,u,m)=>{const t=one('SELECT id,username,display,avatar FROM users WHERE username=?',m[1]);if(!t||blk(t.id,u.id))return bad(s,404,'No such user');run('UPDATE messages SET seen=1 WHERE a=? AND b=?',t.id,u.id);
 send(s,200,{user:t,canSend:canDM(u.id,t.id),messages:all('SELECT id,a,b,ts,text FROM (SELECT * FROM messages WHERE (a=? AND b=?) OR (a=? AND b=?) ORDER BY id DESC LIMIT 200) ORDER BY id',u.id,t.id,t.id,u.id)})});
R('POST',`/dm/(${U_})`,(q,s,u,m,b)=>{const t=one('SELECT id FROM users WHERE username=?',m[1]),x=String(b.text||'').trim().slice(0,1000);if(!t||!x)return bad(s,400,'Invalid');if(!canDM(u.id,t.id))return bad(s,403,'You can only message people you follow or who follow you');run('INSERT INTO messages(a,b,ts,text) VALUES(?,?,?,?)',u.id,t.id,now(),x);send(s,200,{ok:1})});
const MT={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.json':'application/json'};
http.createServer(async(req,res)=>{for(const[k,v]of Object.entries({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'same-origin'}))res.setHeader(k,v);
 try{const url=new URL(req.url,'http://x');
  if(url.pathname.startsWith('/api/')){if(req.method!=='GET'&&req.headers['x-requested-with']!=='trainlog')return bad(res,403,'Bad request');
   for(const[m,re,fn,open,raw]of routes){const mt=req.method===m&&url.pathname.match(re);if(!mt)continue;const u=authed(req);if(!open&&!u)return bad(res,401,'Not signed in');const b=m==='GET'?{}:raw?await readRaw(req,6e6):await readBody(req);return fn(req,res,u,mt,b)}return bad(res,404,'Not found')}
  let f=path.join(PUB,decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));if(!f.startsWith(PUB)||!fs.existsSync(f)||fs.statSync(f).isDirectory())f=path.join(PUB,'index.html');
  res.writeHead(200,{'Content-Type':MT[path.extname(f)]||'application/octet-stream','Cache-Control':'no-cache'});fs.createReadStream(f).pipe(res)}
 catch(e){if(!res.headersSent)bad(res,e.message==='Too large'?413:e.message==='Bad JSON'?400:500,['Too large','Bad JSON'].includes(e.message)?e.message:'Server error');else res.end()}
}).listen(PORT,()=>console.log('Training Log Social on :'+PORT+' data in '+DATA));
