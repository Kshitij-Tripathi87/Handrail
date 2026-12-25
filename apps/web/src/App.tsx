import {useState} from "react";
type Session={principalId:string;organizationId:string;roles:string[];csrfToken:string};
export default function App(){
 const [session,setSession]=useState<Session|null>(null),[username,setUsername]=useState(""),[password,setPassword]=useState(""),[action,setAction]=useState(""),[status,setStatus]=useState("Not checked"),[result,setResult]=useState<unknown>(null);
 async function login(){try{const r=await fetch("/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({organizationId:"10000000-0000-4000-8000-000000000001",username,password})});const b=await r.json();setPassword("");if(r.ok){setSession(b);setResult(null);}else setResult(b);}catch{setResult({error:"API unavailable"});}}
 async function logout(){if(!session)return;const r=await fetch("/auth/logout",{method:"POST",headers:{"X-CSRF-Token":session.csrfToken}});if(r.ok||r.status===401){setSession(null);setResult(null);}else setResult(await r.json());}
 async function lookup(){const r=await fetch("/v1/actions/"+encodeURIComponent(action));setResult(await r.json());if(r.status===401)setSession(null);}
 async function health(){try{const r=await fetch("/health");setStatus(r.ok?"Connected — shadow only":"Unavailable");}catch{setStatus("Unavailable");}}
 return <main style={{maxWidth:840,margin:"48px auto",padding:24,fontFamily:"system-ui",color:"#172331"}}><h1>Handrail</h1><p>Synthetic shadow environment</p>
 <section style={{border:"1px solid #cbd5e1",padding:24,marginBottom:20}}><h2>Service health</h2><p>{status}</p><button onClick={health}>Check health</button></section>
 {!session?<form onSubmit={e=>{e.preventDefault();void login();}}><h2>Operator sign in</h2><label>Username <input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required/></label><br/><label>Password <input autoComplete="current-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} required/></label><br/><button type="submit">Sign in</button></form>:<section><h2>Operator console</h2><p>Authenticated role: {session.roles.join(", ")}</p><button onClick={logout}>Sign out</button><h3>Inspect recorded action</h3><label>Action ID <input value={action} onChange={e=>setAction(e.target.value)}/></label><button disabled={!action} onClick={lookup}>Load actual action</button></section>}
 {result!==null&&<pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{JSON.stringify(result,null,2)}</pre>}
 <p>Live dispatch, approvals, environment changes, and certified receipts remain disabled.</p></main>
}
