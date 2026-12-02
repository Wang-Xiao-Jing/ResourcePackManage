namespace EditorCore {
  type CloseState={revision:number;dirty:boolean;pendingExport?:string;busy?:boolean};

  export function needsDocumentSave(document:CloseState){
    return document.dirty||Boolean(document.pendingExport);
  }

  export type LocalSaveFormat='png'|'ase'|'either';
  export async function localSaveFormat(doc:Pick<TimelineDoc,'layers'|'frames'>,file:string|undefined,saveAs:boolean,
    confirm:()=>Promise<'ase'|'png'|'cancel'>):Promise<LocalSaveFormat|null>{
    const ase=Boolean(file&&/\.(ase|aseprite)$/i.test(file));
    if(doc.layers.length>1||doc.frames.length>1){
      if(ase&&!saveAs)return 'ase';
      const choice=await confirm();
      return choice==='cancel'?null:choice;
    }
    return saveAs||!file?'either':ase?'ase':'png';
  }

  export class LocalTextureTargets{
    private readonly reserved=new Set<string>();
    claim<T extends {localIdentity?:string}>(identity:string,owner:T|undefined,documents:Iterable<T>){
      if(this.reserved.has(identity)||Array.from(documents).some(document=>document!==owner&&document.localIdentity===identity))return null;
      this.reserved.add(identity);
      return ()=>this.reserved.delete(identity);
    }
    async writeCopy<T extends {localIdentity?:string},Result>(identity:string,documents:Iterable<T>,write:()=>Promise<Result>){
      const release=this.claim(identity,undefined,documents);
      if(!release)return null;
      try{return await write();}finally{release();}
    }
  }

  export function projectDocuments<T extends {source:DocumentSource}>(documents:ReadonlyMap<string,T>){
    return new Map(Array.from(documents).filter(([,document])=>document.source==='project'));
  }

  export function snapshotDocuments<T extends CloseState>(documents:ReadonlyMap<string,T>){
    return Array.from(documents,([key,document])=>({key,document,revision:document.revision}));
  }

  export function documentsCanClose<T extends CloseState>(
    documents:ReadonlyMap<string,T>,snapshot:ReturnType<typeof snapshotDocuments<T>>,discard=false,
  ){
    return documents.size===snapshot.length&&snapshot.every(({key,document,revision})=>
      documents.get(key)===document&&document.revision===revision&&!document.busy&&(discard||!needsDocumentSave(document)));
  }

  export async function saveDocumentsForClose<T extends CloseState>(
    documents:ReadonlyMap<string,T>,snapshot:ReturnType<typeof snapshotDocuments<T>>,
    flush:()=>void,save:(document:T)=>Promise<boolean>,
  ){
    for(const {key,document,revision} of snapshot){
      flush();
      if(documents.get(key)!==document||document.revision!==revision||document.busy)return false;
      if(needsDocumentSave(document)&&!await save(document))return false;
    }
    flush();
    return documentsCanClose(documents,snapshot);
  }

  export function drawingPageActive(isLibrary:boolean,isDrawMode:boolean,visible:boolean){
    return isLibrary&&isDrawMode&&visible;
  }
}
