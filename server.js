import express from 'express';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
const env=process.env, db=new DatabaseSync(env.DB_FILE||'shop.db');
const RZ=env.RAZORPAY_API||'https://api.razorpay.com/v1';
const q=(s,...a)=>db.prepare(s).all(...a), one=(s,...a)=>db.prepare(s).get(...a), run=(s,...a)=>db.prepare(s).run(...a);
db.exec(`CREATE TABLE IF NOT EXISTS services(id INTEGER PRIMARY KEY,name TEXT,about TEXT,price INTEGER,image TEXT,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY,ref TEXT UNIQUE,service TEXT,price INTEGER,barber TEXT,date TEXT,time TEXT,name TEXT,phone TEXT,status TEXT,paid INTEGER DEFAULT 0,order_id TEXT,payment_id TEXT,created INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS one_slot ON bookings(barber,date,time) WHERE status!='cancelled';
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);`);
const img=id=>`https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=900&q=70`;
const P=['1503951914875-452162b0f3f1','1621605815971-fbc98d665033','1585747860715-2ba37e788b70','1599351431202-1e0f0137899a','1622286342621-4bd786c2447c','1512690459411-b9245aed614b'];
const defaults={name:'The Gilded Blade',tagline:'Sharp cuts and hot-towel shaves, by appointment',phone:'+91 00000 00000',address:'Add your shop address',open:'10:00',close:'20:00',closedDays:'',override:'auto',slots:'10:00,10:45,11:30,12:15,14:00,14:45,15:30,16:15,17:00,17:45,18:30,19:15',barbers:'Barber 1,Barber 2',hero:img(P[2]),offer:'',testimonials:'Sample review: replace with a real customer quote | Customer name'};
for(const [k,v] of Object.entries(defaults)) run('INSERT OR IGNORE INTO settings VALUES(?,?)',k,v);
if(!one('SELECT 1 x FROM services')) [['Haircut','Consultation, scissor or clipper cut, wash and finish.',350],['Beard Trim','Shape, line-up and beard oil.',200],['Haircut + Beard','The full tidy-up in one sitting.',500],['Hair Styling','Wash, blow-dry and styling.',300],['Kids Haircut','A patient cut for under-12s.',250],['Premium Grooming','Cut, beard, hot towel, facial cleanse and head massage.',1200]]
 .forEach((s,i)=>run('INSERT INTO services(name,about,price,image) VALUES(?,?,?,?)',...s,img(P[i])));
const cfg=()=>Object.fromEntries(q('SELECT k,v FROM settings').map(r=>[r.k,r.v]));
const list=s=>s.split(',').map(x=>x.trim()).filter(Boolean);
const now=()=>{const s=new Date().toLocaleString('sv-SE',{timeZone:'Asia/Kolkata'});return{date:s.slice(0,10),time:s.slice(11,16)}};
const day=d=>new Date(d+'T00:00:00Z').getUTCDay();
const closedOn=(c,d)=>list(c.closedDays).map(Number).includes(day(d));
function isOpen(c){ if(c.override!=='auto') return c.override==='open'; const n=now(); return !closedOn(c,n.date)&&n.time>=c.open&&n.time<c.close; }
const expire=()=>run("UPDATE bookings SET status='cancelled' WHERE status='held' AND created<?",Date.now()-15*60e3);
function free(date,barber){ expire(); const c=cfg(),n=now();
 const max=new Date(Date.parse(n.date)+30*864e5).toISOString().slice(0,10);
 if(!/^\d{4}-\d\d-\d\d$/.test(date)||isNaN(Date.parse(date))||date<n.date||date>max||closedOn(c,date)||!list(c.barbers).includes(barber)) return [];
 const taken=new Set(q("SELECT time FROM bookings WHERE date=? AND barber=? AND status!='cancelled'",date,barber).map(r=>r.time));
 return list(c.slots).filter(t=>!taken.has(t)&&t>=c.open&&t<c.close&&(date>n.date||t>n.time)); }
const hmac=(k,d)=>crypto.createHmac('sha256',k).update(d).digest('hex');
const same=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
function confirm(order,pay){ const b=one('SELECT * FROM bookings WHERE order_id=?',order); if(!b) return null;
 try{ run("UPDATE bookings SET paid=1,payment_id=?,status=CASE WHEN status='held' OR (status='cancelled' AND payment_id IS NULL) THEN 'confirmed' ELSE status END WHERE id=?",pay,b.id); }
 catch{ run('UPDATE bookings SET paid=1,payment_id=? WHERE id=?',pay,b.id); }
 return one('SELECT ref,service,barber,date,time,price,status,paid FROM bookings WHERE id=?',b.id); }
const app=express(); app.set('trust proxy',1);
app.post('/api/webhook',express.raw({type:'*/*'}),(req,res)=>{
 const s=env.RAZORPAY_WEBHOOK_SECRET; if(!s||!same(req.get('x-razorpay-signature'),hmac(s,req.body))) return res.sendStatus(400);
 const e=JSON.parse(req.body); if(e.event==='payment.captured'){const p=e.payload.payment.entity;confirm(p.order_id,p.id)} res.sendStatus(200); });
app.use(express.json({limit:'20kb'}),express.static('public',{maxAge:'1h'}));
const bad=(res,m,c=400)=>res.status(c).json({error:m});
app.get('/api/site',(req,res)=>{const c=cfg();res.json({...c,isOpen:isOpen(c),today:now().date,services:q('SELECT * FROM services WHERE active=1'),online:!!(env.RAZORPAY_KEY_ID&&env.RAZORPAY_KEY_SECRET)})});
app.get('/api/slots',(req,res)=>res.json(free(String(req.query.date),String(req.query.barber))));
app.post('/api/book',async(req,res)=>{
 const {serviceId,barber,date,time,name,phone,pay}=req.body||{};
 const s=one('SELECT * FROM services WHERE id=? AND active=1',Number(serviceId)||0);
 if(!s) return bad(res,'Choose a service.');
 if(typeof name!=='string'||name.trim().length<2||name.length>60) return bad(res,'Enter your name.');
 if(!/^[6-9]\d{9}$/.test(phone)) return bad(res,'Enter a 10-digit Indian mobile number.');
 const online=pay==='online';
 if(online&&!(env.RAZORPAY_KEY_ID&&env.RAZORPAY_KEY_SECRET)) return bad(res,'Online payment is not set up yet. Choose pay at shop.',503);
 if(!free(String(date),String(barber)).includes(time)) return bad(res,'That slot is not available. Pick another.',409);
 const ref='GB-'+crypto.randomBytes(4).toString('hex').toUpperCase();
 try{run('INSERT INTO bookings(ref,service,price,barber,date,time,name,phone,status,created) VALUES(?,?,?,?,?,?,?,?,?,?)',ref,s.name,s.price,barber,date,time,name.trim(),phone,online?'held':'pending',Date.now())}
 catch{return bad(res,'Someone just took that slot. Pick another.',409)}
 if(!online) return res.json({booking:{ref,service:s.name,barber,date,time,price:s.price,status:'pending',paid:0}});
 try{ const r=await fetch(RZ+'/orders',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(env.RAZORPAY_KEY_ID+':'+env.RAZORPAY_KEY_SECRET).toString('base64')},body:JSON.stringify({amount:s.price*100,currency:'INR',receipt:ref})});
  if(!r.ok) throw 0; const o=await r.json(); run('UPDATE bookings SET order_id=? WHERE ref=?',o.id,ref);
  res.json({order:{id:o.id,amount:o.amount,key:env.RAZORPAY_KEY_ID}}); }
 catch{ run("UPDATE bookings SET status='cancelled' WHERE ref=?",ref); bad(res,'Could not start payment. Try again.',502); } });
app.post('/api/verify',(req,res)=>{const {razorpay_order_id:o,razorpay_payment_id:p,razorpay_signature:g}=req.body||{};
 if(!env.RAZORPAY_KEY_SECRET||!o||!p||!same(g,hmac(env.RAZORPAY_KEY_SECRET,o+'|'+p))) return bad(res,'Payment could not be verified.');
 const b=confirm(o,p); b?res.json({booking:b}):bad(res,'Booking not found.',404)});
const sessions=new Map(), tries=new Map();
app.post('/api/login',(req,res)=>{const t=tries.get(req.ip)||{n:0,at:Date.now()};if(Date.now()-t.at>9e5){t.n=0;t.at=Date.now()}
 if(t.n>=5) return bad(res,'Too many attempts. Wait 15 minutes.',429);
 if(!env.ADMIN_PASSWORD||!same(req.body?.password,env.ADMIN_PASSWORD)){t.n++;tries.set(req.ip,t);return bad(res,'Wrong password.',401)}
 const id=crypto.randomBytes(32).toString('hex');sessions.set(id,Date.now()+288e5);
 res.cookie('sid',id,{httpOnly:true,sameSite:'strict',secure:env.NODE_ENV==='production',maxAge:288e5}).json({ok:true})});
const admin=express.Router();
admin.use((req,res,next)=>{const id=/sid=(\w+)/.exec(req.headers.cookie||'')?.[1];sessions.get(id)>Date.now()?next():bad(res,'Please log in.',401)});
admin.get('/data',(req,res)=>{expire();res.json({settings:cfg(),services:q('SELECT * FROM services WHERE active=1'),bookings:q('SELECT * FROM bookings ORDER BY date DESC,time DESC LIMIT 200')})});
admin.post('/service',(req,res)=>{const {id,name,about,price,image}=req.body;
 if(!name?.trim()||!Number.isInteger(price)||price<1||!/^https:\/\//.test(image)) return bad(res,'Need a name, whole-rupee price and https image link.');
 id?run('UPDATE services SET name=?,about=?,price=?,image=? WHERE id=?',name,about||'',price,image,id):run('INSERT INTO services(name,about,price,image) VALUES(?,?,?,?)',name,about||'',price,image);res.json({ok:true})});
admin.delete('/service/:id',(req,res)=>{run('UPDATE services SET active=0 WHERE id=?',req.params.id);res.json({ok:true})});
admin.post('/booking/:id',(req,res)=>{const s=req.body.status;if(!['confirmed','cancelled'].includes(s)) return bad(res,'Bad status.');
 try{run('UPDATE bookings SET status=? WHERE id=?',s,req.params.id);res.json({ok:true})}catch{bad(res,'That slot is now taken.',409)}});
admin.post('/settings',(req,res)=>{const b=req.body,hm=/^([01]\d|2[0-3]):[0-5]\d$/;
 if(!hm.test(b.open)||!hm.test(b.close)||b.open>=b.close||!list(String(b.slots)).every(t=>hm.test(t))||!['auto','open','closed'].includes(b.override)) return bad(res,'Check hours and slots (24-hour HH:MM).');
 for(const k in defaults) if(typeof b[k]==='string') run('UPDATE settings SET v=? WHERE k=?',b[k],k);res.json({ok:true})});
app.use('/api/admin',admin);
app.listen(env.PORT||3000,()=>console.log('http://localhost:'+(env.PORT||3000)));
