import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {HistoryTransfer} from './components/common/HistoryTransfer';
import {historyBackup} from './lib/records';
import './index.css';

function Launch(){
  const [ready,open]=useState(()=>{
    try{
      return localStorage.getItem('gatekeep_setup_v1')==='done'||
        Object.keys(historyBackup(localStorage).records).length>0;
    }catch{return false}
  });
  const [error,setError]=useState('');
  if(ready)return <App/>;
  return <main className="min-h-screen bg-slate-950 text-slate-100 p-6">
    <div className="mx-auto max-w-2xl space-y-5 pt-8">
      <div className="text-xs font-bold text-cyan-300 tracking-widest">GATEKEEP SPORTS DESK</div>
      <h1 className="font-bold text-2xl">Bring your records to this browser</h1>
      <p>Choose Preview backup and select your private Gatekeep JSON. Check the counts before merging. Game loading and grading will wait until setup is complete.</p>
      <HistoryTransfer setup/>
      <button className="text-sm underline text-slate-300" onClick={()=>{
        try{localStorage.setItem('gatekeep_setup_v1','done');open(true)}
        catch{setError('Browser storage is unavailable. Enable storage before opening the desk.')}
      }}>Start without history</button>
      <p role="alert" className="text-amber-200">{error}</p>
    </div>
  </main>
}
createRoot(document.getElementById('root')!).render(<Launch/>);
