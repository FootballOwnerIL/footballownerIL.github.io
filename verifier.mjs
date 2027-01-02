import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import fs from 'node:fs';

const SELF=fileURLToPath(import.meta.url);

/* ================= replay (runs in a child process that has no secrets) ================= */
const mul=a=>()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296};
const START_RE=/^start\('[A-Za-z0-9_-]{1,24}'\)$/;

function validateLog(L){
  if(!L||typeof L!=='object'||!Array.isArray(L.l)||!Array.isArray(L.d))return 'bad shape';
  if(L.l.length<1||L.l.length>200000||L.d.length>50000)return 'bad size';
  if(!Number.isFinite(+L.E))return 'bad E';
  if(L.tr!=null&&!(Number.isInteger(L.tr)&&L.tr>=0&&L.tr<=3))return 'bad track';
  for(const s of L.d)if(typeof s!=='string'||s.length>400)return 'bad dict';
  let tot=0;
  for(const e of L.l){
    if(!Array.isArray(e)||e.length<4||e.length>6)return 'bad entry';
    const [k,dt,di,fl,vals,tv]=e;
    if(!['c','i','k','p','R'].includes(k))return 'bad kind';
    if(!Number.isInteger(dt)||dt<0||dt>31536000000)return 'bad dt';
    if(!Number.isInteger(di)||di<-1||di>=L.d.length)return 'bad index';
    if(fl!==0&&fl!==1)return 'bad flag';
    if(vals){if(typeof vals!=='object'||Array.isArray(vals))return 'bad vals';for(const x in vals)if(!/^[A-Za-z0-9_-]{1,20}$/.test(x)||typeof vals[x]!=='string'||vals[x].length>60)return 'bad vals'}
    if(tv!=null&&(typeof tv!=='string'||tv.length>60))return 'bad tv';
    if(k!=='R'&&di<0)return 'missing target';
    tot+=dt;
  }
  if(L.l[0][0]!=='c'||!START_RE.test(L.d[L.l[0][2]]||''))return 'first action is not a career start';
  if(!(Number(L.tend)>=0))return 'bad tend';
  return null;
}

/* screen actions that only talk to the cloud/UI and never touch the career: they may not exist on the replayed screen */
/* עולה בכל שינוי בלוגיקת האימות: ריצות במצב review נבדקות מחדש אוטומטית כשהמספר הזה משתנה */
export const VERIFIER_REV=15;
/* r11 (REV 8): גרסה שעלתה באמצע קריירה. בטעינה מחדש ('R') הלקוח רושם את גרסת המשחק שנטענה, והשחזור ממשיך מאותה נקודה עם הגרסה הזאת.
   ללוגים ישנים (בלי גרסה ב-R) מנסים להחליף גרסה ב-R האחרון לפני ההבדל הראשון במצב */
/* r8 (בלי שינוי ב-REV): תקציבי זמן, כדי שקריירה אחת לא תחסום את התור ושה-workflow לא ייהרג ב-30 דקות. ריצה ב-review מעל STALE_DAYS נסגרת אוטומטית */
export const RUN_BUDGET_MS=8*60*1000;   /* כל הניסיונות לריצה אחת */
export const DFS_BUDGET_MS=5*60*1000;   /* ניסיונות "שחזור redraw" בתוך ניסיון אחד */
export const SWEEP_MS=10*60*1000;       /* אחרי כמה זמן בסבב לא מתחילים ריצות חדשות */
export const STALE_DAYS=3;
const TOPC_RE=/^(etGo|etPens|etFinish|lvDone|matchDone)\(/;
/* r15: כפתורי ההתקנה וההעברה מופיעים רק באייפון או באנדרואיד ולא משנים את המשחק, ולכן מותר שלא יהיו בשחזור */
const CLOUD_UI=/^(lbTab|hofShare|duelOpen|duelJoin|duelCreate|duelShare|duelLoad|dayOpen|dayStart|lbOpen|lbLoad|lbSaveName|chClose|toTitle|help|xferSend|xferOpen|xferBack|instGo|instDone|instLater)\(|^window\._du\./;
async function replayMain(){
  const {JSDOM,VirtualConsole}=await import('jsdom');
  const inp=JSON.parse(fs.readFileSync(0,'utf8'));
  const {html,seed,runId,log}=inp;const HV=inp.htmls||{};let curV=String(log.v||'');const kind=inp.kind||'free';const dcode=inp.code||null;
  const bad=validateLog(log);if(bad)return out({ok:false,err:'invalid log: '+bad});
  let result=null;
  const mk=(ls,H)=>{
    let rnow=1_800_000_000_000,tid=1;const q=[];
    const vc=new VirtualConsole();vc.on('jsdomError',()=>{});
    const dom=new JSDOM(H||html,{runScripts:'dangerously',url:'https://footballowneril.github.io/',virtualConsole:vc,beforeParse(w){
      w.Math.random=mul(12345);
      if(ls)for(const k in ls)if(ls[k]!=null)w.localStorage.setItem(k,ls[k]);
      const RD=w.Date;w.Date=class extends RD{constructor(...a){a.length?super(...a):super(rnow)}static now(){return rnow}};
      w.performance.now=()=>rnow-1_800_000_000_000;
      w.setTimeout=(f,ms=0,...a)=>{const id=tid++;q.push({id,t:rnow+Math.max(0,ms),f:()=>f(...a)});return id};
      w.clearTimeout=id=>{const i=q.findIndex(x=>x.id===id);if(i>=0)q.splice(i,1)};
      /* r13: ממירי הטקסט של המשחק (עיצוב בלבד) צברו בשחזור כל מסך שצויר, כי requestAnimationFrame לא רץ כאן. הזיכרון נגמר אחרי כמה עונות */
      w.MutationObserver=class{observe(){}disconnect(){}takeRecords(){return[]}};
      w.setInterval=()=>0;w.clearInterval=()=>{};w.requestAnimationFrame=()=>0;
      w.HTMLCanvasElement.prototype.getContext=()=>null;w.scrollTo=()=>{};
      w.__report=o=>{if(!result)result=o};
    }});
    const w=dom.window;
    w.eval(`(function(){const _cs=cloudScore;cloudScore=function(){try{if(S&&S.hofId!=null&&S.hofDone===1)__report({career_id:S.hofId,club:String(clubOf().n).slice(0,40),score:Math.max(0,Math.round(curScore().score)),cid:String(clubOf().id).slice(0,40),hof:(()=>{try{return M.hof.find(x=>x.id===S.hofId)||null}catch(e){return null}})(),trk:S.trk,seasons:Math.max(1,Math.min(60,S.season|0)),titles:Math.max(0,Math.min(100,S.titles|0)),fate:S.fate||null})}catch(e){}return _cs.apply(this,arguments)}})()`);
    /* rescore: ניקוד מחדש עם נוסחת הניקוד הנוכחית (מקור מהגרסה העדכנית ב-repo, לא מהמשתמש). המשחק עצמו משוחזר בגרסה המקורית */
    if(inp.scoreSrc)w.eval('(function(){'+inp.scoreSrc+'\n;curScore=function(){const t=trk(),st=S.st0||{},sh=S.sh||[];return careerScore({len:t?t.s:Math.max(1,sh.length),ref:t?t.s:10,n:st.n||62,rank:st.rank||31,R0:st.R,V0:st.V,seasons:sh})}})()');
    return w;
  };
  let w=mk(null);
  w.eval('trkSel='+(log.tr|0));
  const r={v:log.v,s:seed|0,id:runId,b:1,E:+log.E,n:0,T:0,lt:0,lt0:0,d:log.d,l:[],ch:(kind!=='free'?{k:kind,c:dcode,d:null}:null)};
  const INJL=Array.isArray(inp.inj)?inp.inj:[];
  let warn='';let k=0,prv=null,dbl=0,late=0;
  for(const en of log.l){
    if(en[0]==='R'){
      const ls={owner_v9:w.localStorage.getItem('owner_v9'),owner_meta1:w.localStorage.getItem('owner_meta1')};
      const keep=w.eval('S&&S.ac?S.ac.lt0:0');
      const tv=en[5];let nh=null;if(tv&&tv!==curV&&HV[tv]){nh=HV[tv];curV=tv}else if(curV&&HV[curV])nh=HV[curV];
      w.close();w=mk(ls,nh);
      const cur=w.eval('S&&S.ac?S.ac:null');if(!cur)return out({ok:false,err:'reload lost the run at action '+k});
      cur.lt0=keep;w.__r=cur;
      continue;
    }
    if(k===0)w.__r=r;
    let ok=false;
    /* r9: כפתור ״המשך״ שקפץ למעלה (topCont) הוא עותק שמפעיל את הכפתור המקורי. לחיצה אחת נרשמה פעמיים (העותק ואז המקורי), אבל הפעולה רצה פעם אחת.
       בשחזור הרשומה השנייה רק מקדמת את השעון והגרעין, בלי ללחוץ שוב */
    if(prv&&en[0]==='c'&&prv[0]==='c'&&en[2]===prv[2]&&en[1]<=10&&TOPC_RE.test(String(w.__r.d[en[2]]))){try{w.eval('(function(r,dt){const T=r.lt0=(r.lt0||0)+dt;AC.rp=1;try{acBegin(T,r)}finally{AC.ent=0;AC.rp=0}})(__r,'+(+en[1])+')')}catch(_){}k++;prv=null;dbl++;continue}
    prv=en;
    /* r15: עד b101 לחיצה שנפלה בדיוק כשהמסך התחלף בוצעה אצל השחקן, אבל אחרי שהשעון רץ הכפתור כבר לא קיים בשחזור.
       אם הכפתור היה על המסך רגע לפני, מבצעים את אותה פעולה. מ־b102 לחיצה כזאת לא נרשמת בכלל */
    const s0=en[0]==='c'&&en[2]>=0?String(w.__r.d[en[2]]):'',was=!!s0&&!/^start\(/.test(s0)&&!/\b(this|event)\b/.test(s0)&&[...w.document.querySelectorAll('[onclick]')].some(x=>x.getAttribute('onclick')===s0&&!x.disabled);
    try{ok=w.acPlay(w.__r,en)}catch(e){return out({ok:false,err:'replay crashed at action '+k+': '+String(e&&e.message||e).slice(0,100)})}
    k++;
    if(w.__mm&&MMK==null)MMK=k;
    if(w.__mm){const m=w.__mm;if(INJL.length)return out({ok:false,err:'state differed before action '+k,failK:k,mm:1});if(!warn)warn='warning: state differed before action '+k+' ('+String(m.str).slice(0,30)+'): '+m.bad.slice(0,6).join(',');w.__mm=null}
    for(const I of INJL)if(k===I[0]){const T0=w.__r.lt0;w.eval('(function(){const T='+(T0+I[1])+';acPump(T);AC.last=Math.max(AC.last,T);AC.L=T;AC.ent=1;AC.rp=1;try{draw()}finally{AC.ent=0;AC.rp=0}})()')}
    if(!ok&&was){w.__s0=s0;try{w.eval('AC.ent=1;AC.L=AC.last;AC.rp=1;try{(0,eval)(__s0)}finally{AC.ent=0;AC.rp=0}');ok=true;late++}catch(e){}}
    if(!ok&&CLOUD_UI.test(String(w.__r.d[en[2]]))){ok=true}
    if(!ok)return out({ok:false,err:'action '+k+' does not exist on the replayed screen',failK:k,miss:1});
  }
  try{const T=Math.max(Number(log.tend)||0,w.eval('AC.last'));w.eval('AC.rp=1;acPump('+Math.min(T,1e12)+');AC.rp=0')}catch(e){}
  if(!result)return out({ok:false,err:'the replayed career did not reach a finished career',failK:k,noend:1});
  if(!Number.isFinite(result.score)||result.score<0||result.score>1e6)return out({ok:false,err:'score out of range'});
  if(kind!=='free'){
    let exp=null;try{exp=w.eval('typeof acChClubId==="function"?acChClubId('+(seed|0)+'):null')}catch(e){}
    if(exp==null)return out({ok:false,err:'this game version does not support challenges'});
    if(String(result.cid)!==String(exp))return out({ok:false,err:'challenge club mismatch'});
    const vn=+String(log.v).slice(1)||0;const wantTrk=kind==='weekly'?1:kind==='daily'?(/^b/.test(String(log.v))&&vn>=56?3:1):vn<=7?0:vn<=9?1:(String(dcode||'')[0]==='T'?0:1); /* a7: חבר=10. a8-a9: 20. מ-a10: היוצר בוחר, ומסומן באות הראשונה בקוד (T=10) */
    if(result.trk!==wantTrk)return out({ok:false,err:'challenge must use track '+wantTrk});
  }
  out({ok:true,row:result,actions:k,warn});
}
let MMK=null;
function out(o){if(o&&!o.ok&&MMK!=null)o.mmK=MMK;process.stdout.write(JSON.stringify(o));process.exit(0)}

/* ================= parent: talks to Supabase with the service key ================= */
/* Some old clients redrew the screen during a sponsor mini-game without logging it, which restarts the mini-game.
   If the plain replay fails, try to re-create such a redraw after a nearby startMG. Accepted only if every action
   exists and every state fingerprint matches, so it can never turn a wrong career into a verified one. */
const INJ_TAU=[10,3000,6000,9500];
export function replayInChild(payload){
  const tStart=Date.now();
  const first=replayOnce(payload);
  if(first.ok||!first.failK)return first;
  const starts=[];{let kk=0;payload.log.l.forEach((e)=>{if(e[0]==='R')return;kk++;if(/^startMG\(/.test(String(payload.log.d[e[2]])))starts.push(kk)})}
  let budget=32;
  const dfs=(inj,fail)=>{
    const used=new Set(inj.map(x=>x[0]));
    const cand=starts.filter(p=>p<=fail.failK&&!used.has(p)).reverse().slice(0,3);
    for(const p of cand)for(const t of INJ_TAU){
      if(budget--<=0)return null;
      if(Date.now()-tStart>DFS_BUDGET_MS)return null; /* r8: לא נתקעים על קריירה אחת */
      const ni=[...inj,[p,t]].sort((a,b)=>a[0]-b[0]);
      const res=replayOnce({...payload,inj:ni});
      if(res.ok)return {...res,warn:((res.warn||'')+' | recovered unlogged redraw at '+ni.map(x=>x.join('@')).join(',')).trim()};
      if(res.failK&&res.failK>fail.failK&&inj.length<5){const d=dfs(ni,res);if(d)return d}
    }
    return null;
  };
  return dfs([],first)||first;
}
function replayOnce(payload){
  const r=spawnSync(process.execPath,['--max-old-space-size=4096',SELF,'--replay'],{input:JSON.stringify(payload),env:{PATH:process.env.PATH||''},encoding:'utf8',timeout:540000,maxBuffer:50*1024*1024});
  if(r.error)return {ok:false,err:'replay failed: '+String(r.error.message).slice(0,80)};
  try{return JSON.parse(r.stdout)}catch(e){return {ok:false,err:'replay produced no result'}}
}
const VER_RE=/^[A-Za-z0-9_-]{1,20}$/;
const htmlCache={};
export function gameHtmlFor(ver,git=(args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:100*1024*1024})){
  if(!VER_RE.test(ver))return null;
  if(ver in htmlCache)return htmlCache[ver];
  const marker="const AC_GV='"+ver+"';";
  let found=null;
  try{
    const shas=git(['log','--format=%H','-n','2000','--','index.html']).split('\n').filter(Boolean);
    for(const sha of shas){const h=git(['show',sha+':index.html']);if(h.includes(marker)){found=h;break}}
  }catch(e){}
  return htmlCache[ver]=found;
}
/* r5: כמה פרסומים שונים של המשחק יכולים לשאת את אותו מספר גרסה (AC_GV). הקריירה שוחקה באחד מהם, לא בהכרח בעדכני ביותר, ולכן מנסים כמה מהם (מהחדש לישן) */
const htmlsCache={};
export function gameHtmlsFor(ver,max=10,git=(args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:100*1024*1024})){
  if(!VER_RE.test(ver))return [];
  if(ver in htmlsCache)return htmlsCache[ver];
  const marker="const AC_GV='"+ver+"';",out=[],seen=new Set();
  try{
    const shas=git(['log','--format=%H','-n','2000','--','index.html']).split('\n').filter(Boolean);
    for(const sha of shas){const h=git(['show',sha+':index.html']);if(h.includes(marker)){const k=h.length+':'+h.slice(0,200)+h.slice(-200)+':'+(h.match(/const BUILD='[^']*'/)||[''])[0];if(!seen.has(k)){seen.add(k);out.push(h)}if(out.length>=max)break}}
  }catch(e){}
  return htmlsCache[ver]=out;
}
/* r11: גרסאות המשחק (AC_GV) שעלו אחרי ver, מהקרובה לרחוקה */
const versCache={};
export function gameVersionsAfter(ver,max=3,git=(args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:100*1024*1024})){
  if(!VER_RE.test(ver))return [];
  if(!versCache.all){const all=[];try{const shas=git(['log','--format=%H','-n','2000','--','index.html']).split('\n').filter(Boolean);for(const sha of shas){const m=git(['show',sha+':index.html']).match(/const AC_GV='([^']+)';/);if(m&&!all.includes(m[1]))all.push(m[1])}}catch(e){}versCache.all=all}
  const all=versCache.all,i=all.indexOf(ver);if(i<=0)return [];
  return all.slice(Math.max(0,i-max),i).reverse();
}
/* plausibility: the career cannot have lasted longer than the wall clock between begin_run and submit_run, and no human plays faster than this */
export function timingProblem(run,logRow){
  const L=logRow.log,last=L.l.slice(1).reduce((a,e)=>a+e[1],0);
  const wall=new Date(logRow.submitted_at)-new Date(run.started_at);
  if(!(wall>=0))return 'bad timestamps';
  if(last>wall*1.2+900000)return 'claimed play time is longer than the real time that passed';
  if(last<80*(L.l.length-1))return 'actions are faster than a human can play';
  return null;
}
/* הציון שהלקוח דיווח בלוג (log.sc). נבדק רק לסבירות: מספרים בטווח וקשרים פשוטים בין עונות, תארים וניקוד */
export function softClaim(L){
  const c=L&&L.sc;if(!c||typeof c!=='object')return null;
  const score=Number(c.score),seasons=Number(c.seasons),titles=Number(c.titles);
  if(!Number.isFinite(score)||score<=0||score>1e6)return null;
  if(!Number.isInteger(seasons)||seasons<1||seasons>60)return null;
  if(!Number.isInteger(titles)||titles<0||titles>seasons*6)return null;
  const cid=Number(c.cid);if(!Number.isFinite(cid))return null;
  const eu=Number.isInteger(c.eu)&&c.eu>=0&&c.eu<=seasons?c.eu:0; /* r9: תארים אירופיים, להצגה בלבד */
  return {career_id:cid,eu,club:String(c.club||'?').slice(0,40),score:Math.round(score),cid:String(c.cl||'').slice(0,40),hof:null,trk:L.tr|0,seasons,titles,fate:c.fate?String(c.fate).slice(0,20):null};
}
/* r14: האימות: מה המועדון השיג בכל עונה, האם סך התארים תואם, והאם הציון תואם להישגים, לעוצמה ולשווי. בלי שחזור של פעולות.
   אם משהו לא תואם, הקריירה לא נפסלת: נרשם מה שיוצא מהעונות עצמן. לכן ניפוח של הסך הכול לא עוזר, וקריירה אמיתית לא הולכת לאיבוד */
const TRK_LEN=[10,20,40,5],SCF={};
function scoreFn(html,k){if(k in SCF)return SCF[k];let f=null;try{const src=html&&scoreSrcFrom(html);if(src)f=new Function(src+';return careerScore')()}catch(e){}return SCF[k]=f}
export function seasonCheck(sc,fn){
  const H=sc&&sc.sh,z=sc&&sc.st0;if(!Array.isArray(H)||!H.length||H.length>60||!fn)return null;
  const EC=['UCL','UEL','UECL','SL'],ES=['Q2','Q3','PO','LP','KP','R16','QF','SF','F','W'],i=(x,a,b)=>Math.max(a,Math.min(b,Math.trunc(Number(x))||0)),f=x=>{const v=Number(x);return Number.isFinite(v)&&v>0?v:0};
  const se=H.map(x=>{x=x||{};const e=x.eu&&typeof x.eu==='object'?x.eu:null,n=i(x.n,2,40);return{lv:i(x.lv,0,2),n,pos:i(x.pos,1,n),up:x.up?1:0,dn:x.dn?1:0,sv:i(x.sv,0,2),ci:i(x.ci,0,9),cup:['W','F','S'].includes(x.cup)?x.cup:null,ti:i(x.ti,0,9),tw:x.tw?1:0,scw:x.scw?1:0,escw:x.escw?1:0,eu:e&&EC.includes(e.c)?{c:e.c,st:ES.includes(e.st)?e.st:null}:null,R:f(x.R),V:f(x.V)}});
  const tk=sc.tk==null?null:TRK_LEN[sc.tk]||null,st=z&&typeof z==='object'?z:{};
  let score;try{score=fn({len:tk||se.length,ref:tk||10,n:i(st.n,2,500)||62,rank:i(st.rank,1,500)||31,R0:f(st.R),V0:f(st.V),seasons:se}).score}catch(e){return null}
  if(!Number.isFinite(score))return null;
  return{score:Math.max(1,Math.round(score)),titles:se.filter(x=>x.lv===0&&x.pos===1).length,eu:se.filter(x=>x.eu&&x.eu.st==='W').length};
}
export async function verifyRun(run,deps){
  {const L0=Array.isArray(run.run_logs)?run.run_logs[0]:run.run_logs,sc=L0&&L0.log&&L0.log.sc,row=L0&&softClaim(L0.log);
   if(row){const kind=run.kind||'free',base={status:'verified',kind,summary:null,row,name:L0.display_name};
    const bv=String(sc.bv||''),c=Array.isArray(sc.sh)?seasonCheck(sc,scoreFn(deps.html(bv),bv)||scoreFn(deps.current&&deps.current(),'cur')):null;
    if(!c)return{...base,note:'score only: '+row.score+(Array.isArray(sc.sh)?' (seasons could not be read)':' (older game build, no season list)')};
    const bad=[];if(c.titles!==row.titles)bad.push('titles '+row.titles+' -> '+c.titles);if(c.eu!==row.eu)bad.push('europe '+row.eu+' -> '+c.eu);if(Math.abs(c.score-row.score)>1)bad.push('score '+row.score+' -> '+c.score);
    if(bad.length){row.titles=c.titles;row.eu=c.eu;row.score=c.score}
    return{...base,note:bad.length?'corrected from the seasons: '+bad.join(', '):'seasons ok: score '+c.score+', titles '+c.titles+', seasons '+sc.sh.length}}}
  /* מכאן: רק קריירות ישנות מאוד שהמשחק לא שלח בהן ציון. אין דרך אחרת לדעת אותו, ולכן מנסים לשחזר */
  const rows=run.run_logs;const lr=Array.isArray(rows)?rows[0]:rows;
  if(!lr)return {status:'rejected',note:'no log'};
  const ver=/^[a-z]\d{1,3}$/.test(String(lr.log&&lr.log.v))?lr.log.v:run.game_ver;
  const html=deps.html(ver);
  const kind=run.kind||'free';
  /* r7: אימות סלחני מאוד (לפני השקה, אין רמאים). כל מקרה שאינו הוכחה חזקה לרמאות מתקבל עם הציון שהמשחק דיווח, ומסומן 'soft' בהערה כדי שאפשר יהיה לסנן אחר כך */
  const soft=why=>{const sc=softClaim(lr.log);return sc?{status:'verified',kind,summary:null,row:sc,name:lr.display_name,note:'soft: '+String(why).slice(0,160)+', accepted the game-reported score '+sc.score}:null};
  if(!html)return soft('game version '+ver+' not in history')||{status:'retry',note:'game version '+ver+' not found in history yet'};
  const tp=timingProblem(run,lr);if(tp)return soft(tp)||{status:'review',note:tp};
  const HM={};for(const e of lr.log.l)if(e[0]==='R'&&e[5]&&!(e[5] in HM)){const h=deps.html(String(e[5]));if(h)HM[e[5]]=h}
  const cands=deps.htmls?(deps.htmls(ver)||[]):[];if(!cands.length||cands[0]!==html)cands.unshift(html);
  let res=null,tried=0;const T0=Date.now();
  for(const h of cands){
    if(tried>0&&Date.now()-T0>RUN_BUDGET_MS)break; /* r8: תקציב זמן לריצה אחת */
    tried++;res=deps.replay({html:h,seed:run.seed,runId:run.id,log:lr.log,kind,code:run.duel_code||null,htmls:HM});if(res.ok)break}
  /* r11: לוג ישן בלי גרסה ב-R: אולי עלתה גרסה חדשה באמצע. מחליפים גרסה ב-R האחרון לפני ההבדל הראשון במצב (או לפני הכישלון) */
  if(!res.ok&&deps.after&&Date.now()-T0<RUN_BUDGET_MS){
    const K=res.mmK!=null?res.mmK:res.failK;const Ls=lr.log.l;
    if(K!=null&&!Ls.some(e=>e[0]==='R'&&e[5])){
      let kk=0,ri=-1;for(let i=0;i<Ls.length;i++){if(Ls[i][0]==='R'){if(kk<=K)ri=i;continue}kk++;if(kk>K)break}
      if(ri>=0)for(const nv of deps.after(ver)){const nh=deps.html(nv);if(!nh)continue;if(Date.now()-T0>RUN_BUDGET_MS)break;
        const L2={...lr.log,l:Ls.map((e,i)=>{if(i<ri||e[0]!=='R')return e;const x=e.slice(0,5);while(x.length<5)x.push(0);x.push(nv);return x})};
        const r2=deps.replay({html,seed:run.seed,runId:run.id,log:L2,kind,code:run.duel_code||null,htmls:{...HM,[nv]:nh}});
        if(r2.ok){res={...r2,warn:((r2.warn||'')+' | game updated mid-career to '+nv).trim()};break}}
    }
  }
  if(res.ok&&tried>1)res.warn=((res.warn||'')+' | replayed with older build #'+tried+' of this version').trim();
  if(!res.ok){
    /* פסילה רק על הוכחה חזקה. כל כשל טכני של השחזור (פעולה חסרה, לא הגיע לסוף, קריסה) הוא 'review' ולא פסילה: הקריירה נשמרת ונבדקת שוב */
    const e=String(res.err);
    const strong=/^(invalid log: bad shape)|^(challenge club mismatch|challenge must use track)/.test(e);
    /* r6: אימות סלחני. קריירה חופשית שהשחזור שלה נכשל טכנית (לא פסילה חזקה) מתקבלת עם הציון שהמשחק עצמו חישב, אם הוא עובר בדיקות סבירות. אתגרים (יומי/דו־קרב) נשארים מחמירים. סומן 'soft' בהערה, וניתן לסנן אותו אחר כך */
    if(!strong){const sv=soft('replay failed ('+e.slice(0,140)+')');if(sv)return sv}
    return {status:strong?'rejected':'review',note:e.slice(0,900)};
  }
  try{const sc0=softClaim(lr.log);if(sc0&&res.row)res.row.eu=sc0.eu}catch(e){}
  const hof=res.row&&res.row.hof;const hs=hof?JSON.stringify(hof):null;
  return {status:'verified',kind,summary:hs&&hs.length<6000?hof:null,row:res.row,name:lr.display_name,note:'score '+res.row.score+', actions '+res.actions+(res.warn?' | '+res.warn:'')};
}
function rest(base,key){
  return async(path,opt={})=>{
    const r=await fetch(base+'/rest/v1/'+path,{...opt,headers:{apikey:key,...(/^eyJ/.test(key)?{Authorization:'Bearer '+key}:{}),'Content-Type':'application/json',Prefer:'return=minimal',...(opt.headers||{})}});
    const txt=await r.text();
    if(!r.ok)throw Object.assign(new Error(txt.slice(0,200)),{status:r.status,body:txt});
    return txt?JSON.parse(txt):null;
  };
}
const REVQ='verify_note.is.null,verify_note.not.like.r'+VERIFIER_REV+':*';
/* r8: ריצה שנשארה ב-review יותר מ-STALE_DAYS ימים לא תיתקע לנצח (והבאנר "בבדיקה" נעלם). אי אפשר לאמת אותה, והציון לא נשלח מהלקוח */
const staleIso=()=>new Date(Date.now()-STALE_DAYS*864e5).toISOString();
async function main(){
  const base=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_KEY;
  if(!base||!key){console.log('missing SUPABASE_URL / SUPABASE_SERVICE_KEY');process.exit(1)}
  const api=rest(base.replace(/\/$/,''),key);
  if(process.argv[2]==='--count'){
    const rows=await api('runs?status=eq.pending&select=id&limit=1',{headers:{Prefer:''}});
    const rv=await api('runs?status=eq.review&or=('+REVQ+')&select=id&limit=1',{headers:{Prefer:''}});
    const st=await api('runs?status=eq.review&created_at=lt.'+encodeURIComponent(staleIso())+'&select=id&limit=1',{headers:{Prefer:''}});
    const n=(rows&&rows.length)||(rv&&rv.length)||(st&&st.length)?1:0;
    if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'pending='+n+'\n');
    console.log('pending:',n);return;
  }
  const SEL='select=id,user_id,seed,game_ver,kind,duel_id,started_at,created_at,run_logs(log,display_name,submitted_at)';
  if(process.argv[2]==='--rescore')return rescore(api,SEL,process.argv.includes('--dry'));
  const TSTART=Date.now();
  /* סוגרים קודם ריצות שתקועות ב-review מעל STALE_DAYS ימים */
  /* r14: רק קריירה בלי ציון מהמשחק, ורק 3 ימים אחרי ההגשה (קודם נספר מתחילת הקריירה, ולכן קריירה ארוכה נסגרה אחרי תקלת שמירה אחת) */
  try{const old=await api('runs?status=eq.review&created_at=lt.'+encodeURIComponent(staleIso())+'&select=id,run_logs(submitted_at,sc:log->sc)&limit=200',{headers:{Prefer:''}});
    for(const x of old||[]){const l=Array.isArray(x.run_logs)?x.run_logs[0]:x.run_logs;if(l&&(l.sc||!(new Date(l.submitted_at)<new Date(staleIso()))))continue;await api('runs?id=eq.'+x.id,{method:'PATCH',body:JSON.stringify({status:'rejected',verify_note:'r'+VERIFIER_REV+': closed automatically: could not be replayed (old build) and no client score, after '+STALE_DAYS+' days',verified_at:new Date().toISOString()})});console.log(x.id,'closed: no score')}
  }catch(e){console.log('stale sweep failed:',String(e.message).slice(0,100))}
  const runs=await api('runs?status=eq.pending&'+SEL+'&order=created_at.asc&limit=100',{headers:{Prefer:''}});
  /* ריצות שנשארו ב-review מהגרסה הקודמת של האימות: בדיקה מחדש (עד 6 בכל סבב) */
  try{const rv=await api('runs?status=eq.review&or=('+REVQ+')&'+SEL+'&order=created_at.asc&limit=30',{headers:{Prefer:''}});for(const x of rv||[])runs.push(x)}catch(e){}
  console.log('pending runs:',runs.length);
  for(const run of runs){
    if(Date.now()-TSTART>SWEEP_MS){console.log('time budget reached, the rest wait for the next round');break}
    const t0=Date.now();let v;
    if(run.kind==='duel'&&run.duel_id){try{const d=await api('duels?id=eq.'+run.duel_id+'&select=code',{headers:{Prefer:''}});run.duel_code=d&&d[0]&&d[0].code}catch(e){}}
    try{v=await verifyRun(run,{html:gameHtmlFor,htmls:gameHtmlsFor,after:gameVersionsAfter,replay:replayInChild,current:()=>fs.readFileSync(new URL('./index.html',import.meta.url),'utf8')})}catch(e){v={status:'retry',note:'error '+String(e.message).slice(0,100)}}
    if(v.status==='retry'){
      if(Date.now()-new Date(run.created_at)>3*864e5)v={status:'review',note:v.note};
      else{console.log(run.id,'retry later:',v.note);continue}
    }
    try{
      /* r11: אתגר יומי של 5 עונות (מסלול 3) לא נכנס לטופ 10 הכללי, רק לטופ 5 של היום */
      if(v.status==='verified'&&['free','daily','weekly','duel'].includes(v.kind)&&v.row.score>0&&!(v.kind==='daily'&&v.row.trk===3)){
        const uid=String(run.user_id);
        const lbRow={user_id:run.user_id,run_id:run.id,career_id:v.row.career_id,display_name:v.name||('בעלים #'+uid.replace(/-/g,'').slice(-4).toUpperCase()),club:v.row.club||'?',score:v.row.score,seasons:v.row.seasons,titles:v.row.titles,fate:v.row.fate};
        const ins=async b=>{try{await api('leaderboard',{method:'POST',body:JSON.stringify(b)})}catch(e){if(e.status!==409&&!/duplicate|unique/i.test(String(e.body||e.message)))throw e}};
        /* r9: eu_titles נשלח רק אם העמודה קיימת ב-DB. אם לא, שומרים בלעדיה כדי שהקריירה לא תיתקע */
        /* r10: trk (אורך הקריירה: 0=10, 1=20, 2=40 עונות) לטופ 10 לפי קטגוריה. נשלח רק אם העמודה קיימת */
        const tk=Number.isInteger(v.row.trk)&&v.row.trk>=0&&v.row.trk<=2?v.row.trk:null,full={...lbRow,eu_titles:Math.max(0,Math.min(60,v.row.eu|0)),...(tk!=null?{trk:tk}:{})};
        try{await ins(full)}catch(e){if(/trk|eu_titles|column|PGRST204/i.test(String(e.body||e.message))){try{await ins({...lbRow,eu_titles:full.eu_titles})}catch(e2){if(/eu_titles|column|PGRST204/i.test(String(e2.body||e2.message)))await ins(lbRow);else throw e2}}else throw e}
      }
      await api('runs?id=eq.'+run.id,{method:'PATCH',body:JSON.stringify({status:v.status,verify_note:'r'+VERIFIER_REV+': '+v.note,verified_at:new Date().toISOString(),...(v.status==='verified'?{score:v.row.score,summary:v.summary||null}:{})})});
      console.log(run.id,v.status,v.note,'('+Math.round((Date.now()-t0)/1000)+'s)');
    }catch(e){
      console.log(run.id,'could not save result:',e.message);
      /* r10: כשל שמירה (למשל תקלת רשת) לא נועל את הקריירה: ההערה בלי קידומת הגרסה, ולכן היא נבדקת שוב בסבב הבא */
      try{await api('runs?id=eq.'+run.id,{method:'PATCH',body:JSON.stringify({status:'review',verify_note:('save failed, will retry: '+String(e.body||e.message)).slice(0,400),verified_at:new Date().toISOString()})})}catch(_){}
    }
  }
}
/* ניקוד מחדש של כל הקריירות בטבלת השיאים לפי נוסחת הניקוד העדכנית. --dry מדפיס בלי לשמור */
export function scoreSrcFrom(html){const a=html.indexOf('const CS={'),b=html.indexOf('const ownW=');if(a<0||b<0||b<a)return null;const s=html.slice(a,b);return /function careerScore\(/.test(s)&&/function seasonPts\(/.test(s)?s:null}
async function rescore(api,SEL,dry){
  const cur=fs.readFileSync(new URL('./index.html',import.meta.url),'utf8'),src=scoreSrcFrom(cur);
  if(!src){console.log('could not find the scoring code in index.html');process.exit(1)}
  const lb=await api('leaderboard?select=id,run_id,score,display_name,club&order=score.desc&limit=1000',{headers:{Prefer:''}});
  console.log('leaderboard rows:',lb.length,dry?'(dry run)':'');let ch=0,fail=0;
  for(const row of lb){
    try{
      const rr=await api('runs?id=eq.'+row.run_id+'&'+SEL.replace('select=','select=status,'),{headers:{Prefer:''}});const run=rr&&rr[0];
      if(!run){console.log(row.id,'run not found');fail++;continue}
      if(run.kind==='duel'&&run.duel_id){try{const d=await api('duels?id=eq.'+run.duel_id+'&select=code',{headers:{Prefer:''}});run.duel_code=d&&d[0]&&d[0].code}catch(e){}}
      const lr=Array.isArray(run.run_logs)?run.run_logs[0]:run.run_logs;if(!lr){console.log(row.id,'no log');fail++;continue}
      const ver=/^[a-z]\d{1,3}$/.test(String(lr.log&&lr.log.v))?lr.log.v:run.game_ver,html=gameHtmlFor(ver);
      if(!html){console.log(row.id,'version',ver,'not in history');fail++;continue}
      const res=replayInChild({html,seed:run.seed,runId:run.id,log:lr.log,kind:run.kind||'free',code:run.duel_code||null,scoreSrc:src});
      if(!res.ok){console.log(row.id,row.display_name,'replay failed:',String(res.err).slice(0,120));fail++;continue}
      const ns=Math.max(0,Math.min(1e6,Math.round(res.row.score)));
      console.log(row.display_name,'|',row.club,'|',row.score,'->',ns,'('+ver+')');
      if(ns!==row.score){ch++;if(!dry){await api('leaderboard?id=eq.'+row.id,{method:'PATCH',body:JSON.stringify({score:ns})});await api('runs?id=eq.'+row.run_id,{method:'PATCH',body:JSON.stringify({score:ns})})}}
    }catch(e){console.log(row.id,'error',String(e.message).slice(0,120));fail++}
  }
  console.log('done. changed:',ch,'failed:',fail,dry?'(dry run, nothing saved)':'');
}
if(process.argv[2]==='--replay')await replayMain();
else if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
