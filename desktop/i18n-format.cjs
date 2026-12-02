(()=>{
  const pattern=()=>/\{([A-Za-z_][\w.-]*)\}/g;
  const extractPlaceholders=template=>new Set([...String(template).matchAll(pattern())].map(match=>match[1]));
  const formatMessage=(template,vars)=>String(template).replace(pattern(),(token,name)=>vars&&Object.hasOwn(vars,name)&&['string','number','boolean'].includes(typeof vars[name])?String(vars[name]):token);
  function resolveMessage(messages,fallbackMessages,key,vars){
    const lookup=dict=>dict&&Object.hasOwn(dict,key)&&typeof dict[key]==='string'?dict[key]:undefined;
    const fallback=lookup(fallbackMessages),current=lookup(messages);
    if(current===undefined)return formatMessage(fallback??key,vars);
    if(fallback!==undefined){
      const actual=extractPlaceholders(current),expected=extractPlaceholders(fallback);
      if(actual.size!==expected.size||[...actual].some(name=>!expected.has(name)))return formatMessage(fallback,vars);
    }
    return formatMessage(current,vars);
  }
  const api={formatMessage,extractPlaceholders,resolveMessage};
  if(typeof module==='object'&&module.exports)module.exports=api;else globalThis.workbenchMessageFormat=api;
})();
