// GemiseTo: manual Ministry snapshots only. No outbound fuel-price requests.
const grades=["95","98","100","diesel","premiumdiesel","lpg"];
const source="Παρατηρητήριο Τιμών Υγρών Καυσίμων";
const json=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
// Add future independently supplied Ministry snapshots to this allowlist.
const officialFiles=["/official-diesel-20261203.json","/official-prices.json"];
const officialDate=d=>d.manualDate||String(d.capturedAt||"").slice(0,10);
function validatedSnapshot(d){
 if(d?.manualOfficial!==true||!String(d.source||"").startsWith(source)||!Array.isArray(d.stations)||d.stations.length>5000)return null;
 const date=officialDate(d);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||Date.parse(date)>Date.now()+86400000)return null;
 const valid=(p,k)=>grades.includes(k)&&p&&typeof p.amount==="number"&&Number.isFinite(p.amount)&&p.amount>=.1&&p.amount<=5&&Number.isFinite(Date.parse(p.updatedAt))&&Date.parse(p.updatedAt)<=Date.parse(date+"T23:59:59+02:00")+7200000&&((k!=="98"&&k!=="100")||new RegExp("\\b"+k+"\\b").test(String(p.product||p.productName||"")))&&String(p.source||d.source).startsWith(source);
 const stations=d.stations.flatMap(s=>{
  if(!s||!s.id||!s.name||!s.street)return [];
  const prices=Object.fromEntries(Object.entries(s.prices||{}).filter(([k,p])=>valid(p,k)).map(([k,p])=>[k,{...p,source,sourceUrl:"https://www.fuelprices.gr/"}]));
  if(!Object.keys(prices).length)return [];
  const products=(Array.isArray(s.products)?s.products:[]).filter(p=>valid(p,p.fuel)).map(p=>({...p,source,sourceUrl:"https://www.fuelprices.gr/"}));
  return [{...s,prices,products}];
 });
 return {...d,source,sourceUrl:"https://www.fuelprices.gr/",mode:"api",manualOfficial:true,manualDate:date,exclusive:true,stale:Date.now()-Date.parse(date+"T23:59:59+02:00")>86400000,stations};
}
async function snapshots(request,env){
 const origin=new URL(request.url).origin;
 const values=await Promise.all(officialFiles.map(async path=>{try{const r=await env.ASSETS.fetch(new Request(origin+path));return r.ok?validatedSnapshot(await r.json()):null}catch{return null}}));
 return values.filter(Boolean).sort((a,b)=>b.manualDate.localeCompare(a.manualDate));
}
async function handle(request,env){
 const url=new URL(request.url),path=url.pathname;
 if(!path.startsWith("/api/"))return env.ASSETS.fetch(request);
 if(request.method!=="GET")return json({error:"Μη επιτρεπτή μέθοδος"},405);
 if(path==="/api/streetview-config"){const key=String(env.GOOGLE_MAPS_EMBED_KEY||"").trim();return json({embedKey:/^[A-Za-z0-9_-]{20,128}$/.test(key)?key:null})}
 if(path==="/api/fueldaddy-test")return json({error:"Η πηγή έχει απενεργοποιηθεί οριστικά."},410);
 if(!["/api/prices","/api/stations","/api/fuels","/api/cached-catalog"].includes(path))return json({error:"Άγνωστο endpoint"},404);
 if(path==="/api/fuels")return json({source,exclusive:true,manualOfficial:true,fuels:grades,partial:true});
 const all=await snapshots(request,env);
 if(path==="/api/cached-catalog")return json({snapshots:all,cachedOnly:true,manualOfficial:true});
 if(path==="/api/stations")return json({source,manualOfficial:true,stations:all.flatMap(d=>d.stations.map(({prices,products,...s})=>s))});
 const fuel=url.searchParams.get("fuel")||"95";
 if(!grades.includes(fuel))return json({error:"Άγνωστο καύσιμο"},400);
 const d=all.find(s=>s.stations.some(st=>st.prices[fuel]));
 if(!d)return json({error:"Δεν έχουν εισαχθεί ακόμη τιμές Παρατηρητηρίου για αυτό το καύσιμο.",source,manualOfficial:true},404);
 return json({...d,stations:d.stations.filter(s=>s.prices[fuel])});
}
export default {fetch:handle};
