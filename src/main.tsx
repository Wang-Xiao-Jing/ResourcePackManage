import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import './style.css';

type Pack = { name: string; scope: string; template: boolean; present: string[]; missing: string[] };
const basename = (path: string) => path.split(/[\\/]/).pop();
function command<T>(action: string, root = '', name = '', detail = '') {
  return invoke<T>('workspace_action', { action, root, name, detail });
}

function Texture({project, path}: {project: string; path: string}) {
  const [image, setImage] = useState('');
  const slot = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let active = true;
    setImage('');
    const observer = new IntersectionObserver(entries => {
      if (!active || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      command<string>('thumbnail', project, '', path).then(value => { if (active) setImage(value); }).catch(() => {});
    }, { rootMargin: '100px' });
    if (slot.current) observer.observe(slot.current);
    return () => { active = false; observer.disconnect(); };
  }, [project, path]);
  return <span className="texture" ref={slot}>{image && <img width="36" height="36" style={{objectFit:'contain'}} src={image} alt=""/>}</span>;
}

function App() {
  const [project, setProject] = useState('');
  const [pack, setPack] = useState<Pack>();
  const [scope, setScope] = useState('');
  const [missing, setMissing] = useState(false);
  const [form, setForm] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState('');
  const [logError, setLogError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(120);
  const [directory, setDirectory] = useState('');
  const [initialized, setInitialized] = useState(!('__OPEN_RESOURCEPACK_PROJECT__' in window));
  async function run(operation: () => Promise<void>, logged = false) {
    setBusy(true); setStatus(''); setLogError(false);
    try { await operation(); } catch (error) { setStatus(String(error)); setLogError(logged); } finally { setBusy(false); }
  }
  async function select(path: string) {
    const data = await command<Pack>('inspect', path);
    setProject(path); setPack(data); setScope(data.scope); setLimit(120); setMissing(false); setDirectory('');
    setForm('');
  }
  async function refresh() { if (project) setPack(await command<Pack>('inspect', project)); }
  useEffect(() => { if ('__OPEN_RESOURCEPACK_PROJECT__' in window) void run(async () => {
    const path = await command<string | null>('initial');
    if (path) await select(path);
  }).finally(() => setInitialized(true)); }, []);
  useEffect(() => {
    if (initialized) void invoke('startup_ready').then(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => void invoke('startup_painted').catch(error => setStatus(String(error)))));
    }).catch(error => setStatus(String(error)));
  }, [initialized]);
  useEffect(() => {
    const focus = () => { if (!busy && project) void run(refresh); };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [project, busy]);
  const candidates = (missing ? pack?.missing : pack?.present)?.filter(path => path.includes(scope.trim())) ?? [];
  const directories = [...new Set(candidates.map(path => path.slice(0, path.lastIndexOf('/') + 1)))].sort();
  const visible = candidates.filter(path => path.startsWith(directory));
  const button = (label: string, work: () => Promise<void>, primary = false) => <button className={primary ? 'primary' : ''} disabled={busy} onClick={() => void run(work)}>{label}</button>;
  async function openProject(action: string) {
    const path = await command<string | null>(action);
    if (path) await select(path);
  }
  return <><header><img src={new URL('./mark.svg', import.meta.url).href}/><strong>资源包工作台</strong><span>Java 版</span></header><div className="layout"><aside><h2>项目</h2>
    {button('打开项目文件…', () => openProject('open'))}{button('打开项目目录…', () => openProject('open_directory'))}
    {project && <small title={project}>{project}</small>}</aside>
  <main><section className="heading"><div><small>资源包管理</small><h1>{pack?.name ?? '打开或创建项目'}</h1></div>{pack && button('导出 ZIP', async () => { const path = await command<string | null>('export', project, pack.name); if (path) setStatus(`已导出到 ${path}`); }, true)}</section>
  <nav>{[['create','新建项目'],['zip','导入 ZIP'],['folder','导入文件夹']].map(([mode,label]) => <button disabled={busy} key={mode} onClick={() => { setForm(mode); setName(''); setDescription(''); }}>{label}</button>)}</nav>
  {form && <form onSubmit={event => { event.preventDefault(); void run(async () => {
    const path = await command<string | null>(form, '', name.trim(), description);
    if (path) await select(path);
  }, true); }}><label>项目名称<input required autoFocus value={name} onChange={event => setName(event.target.value)}/></label>{form === 'create' && <label>资源包描述<input value={description} onChange={event => setDescription(event.target.value)}/></label>}<button className="primary" disabled={busy}>{form === 'create' ? '创建 1.21.3 项目' : '选择导入来源'}</button><button type="button" onClick={() => setForm('')}>取消</button></form>}
  {pack && <article><div className="tools"><h2>贴图资源</h2>{button(pack.template ? '更换原版模板' : '选择原版 JAR', async () => { if (await command('template', project)) await refresh(); })}{button('刷新', refresh)}</div>
    <label>制作范围<input placeholder="按路径筛选，如 _ore" value={scope} onChange={event => { setScope(event.target.value); setLimit(120); }}/></label>
    {button('保存范围', async () => { await command('scope', project, '', scope); setStatus('制作范围已保存'); })}
    <label>资源目录<select value={directory} onChange={event => { setDirectory(event.target.value); setLimit(120); }}><option value="">全部目录</option>{directories.map(path => <option key={path}>{path}</option>)}</select></label>
    <nav><button className={!missing ? 'active' : ''} onClick={() => setMissing(false)}>已有贴图</button><button className={missing ? 'active' : ''} onClick={() => setMissing(true)}>未绘制</button><small>{visible.length} 项</small></nav>
    {missing && !pack.template ? <p>选择对应版本的原版客户端 JAR 后即可按路径查缺。</p> : <ul>{visible.slice(0, limit).map(path => <li key={path}>{!missing && <Texture project={project} path={path}/>}<b>{basename(path)}</b><small>{path}</small></li>)}</ul>}
    {visible.length > limit && <button onClick={() => setLimit(limit + 120)}>显示更多</button>}</article>}
  <footer role="status">{busy ? '正在处理…' : status} {logError && <button onClick={() => void invoke('open_business_log').catch(error => setStatus(previous => `${previous}；${error}`))}>打开日志</button>}</footer></main></div></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
