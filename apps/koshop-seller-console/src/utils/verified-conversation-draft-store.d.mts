type DraftOptions = {
  indexedDB?: IDBFactory | null
  storage?: {getItem(key:string):string|null} | null
  signal?: AbortSignal
  isCurrent?: ()=>boolean
  now?: ()=>number
  expectedContent?: string
}
export function loadVerifiedDraftsAtomic(scope:string,options?:DraftOptions):Promise<Map<string,string>>
export function editVerifiedDraftAtomic(scope:string,chatId:string|number,value:string,options?:DraftOptions):Promise<Map<string,string>>
