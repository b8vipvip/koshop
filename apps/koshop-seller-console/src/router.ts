import {computed,ref} from 'vue'
const path=ref(location.pathname)
addEventListener('popstate',()=>path.value=location.pathname)
export const route=computed(()=>{if(path.value==='/messages/history')return{path:path.value,chatId:undefined,readOnly:false,isHistoryList:true};const match=path.value.match(/^\/messages\/([^/]+)(\/history)?$/);return{path:path.value,chatId:match?.[1],readOnly:match?.[2]==='/history',isHistoryList:false}})
export const primaryPaths=['/','/messages','/messages/history','/orders','/products','/finance','/settings']
export const showBottomNav=computed(()=>path.value!='/login'&&primaryPaths.includes(path.value))
export function navigate(to:string){history.pushState({koshopSellerPreviousEntry:true},'',to);path.value=to;scrollTo(0,0)}
export function goBack(fallback:string){if(history.length>1 && history.state?.koshopSellerPreviousEntry===true)history.back();else navigate(fallback)}
