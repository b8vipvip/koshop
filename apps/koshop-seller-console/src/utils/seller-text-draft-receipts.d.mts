type Owner={scope:string;requestId:string;revision:number;content:string}
export function createSellerTextDraftReceipts():{
  revision(id:string|number):number
  edit(id:string|number):void
  loaded():void
  beginComposition(id:string|number,scope:string,generation:number,token:symbol):void
  endComposition(token:symbol):void
  isComposing(id:string|number,scope:string,generation:number):boolean
  markPersisted(id:string|number,revision:number):void
  needsPersistence(id:string|number):boolean
  notConfirmed(id:string|number,revision:number):boolean
  markPersistenceFence(id:string|number,scope:string,requestId:string):void
  hasPersistenceFence(id:string|number,scope:string,requestId:string):boolean
  clearPersistenceFence(id:string|number,scope:string,requestId:string):void
  remember(id:string|number,scope:string,requestId:string,revision:number,content:string):boolean
  retry(id:string|number,scope:string,revision:number,content:string):string|null
  known(id:string|number,scope:string):Owner|null
  forget(id:string|number,scope:string,requestId:string):void
  settle(id:string|number,scope:string,requestId:string,content:string,draft:string):'mismatch'|'retain-token'|'clear-draft'|'clear-token'
}
