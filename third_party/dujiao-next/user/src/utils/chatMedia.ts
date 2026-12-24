export const isImage=(file:File)=>/^image\/(jpeg|png|gif|webp)$/.test(file.type)
export const isVideo=(file:File)=>/^video\/(mp4|webm|quicktime)$/.test(file.type)

const PREPARATION_TIMEOUT_MS=15000
const cancelled=()=>new DOMException('媒体准备已取消','AbortError')
const timedOut=()=>new DOMException('媒体准备超时，本次文件尚未提交，请重新选择文件。','TimeoutError')
function abortReason(signal:AbortSignal){
 return signal.reason?.name==='TimeoutError'?timedOut():cancelled()
}
function checkSignal(signal?:AbortSignal){
 if(signal?.aborted)throw abortReason(signal)
}
function interrupted(error:unknown){
 const e=error as {name?:string}
 return e?.name==='AbortError'||e?.name==='TimeoutError'
}

// One deadline covers decoding, seeking and canvas encoding together. The
// caller's view/operation abort also stops preparation; no fallback upload
// is silently started when the preparation deadline itself has expired.
async function prepare<T>(parent:AbortSignal|undefined,work:(signal:AbortSignal)=>Promise<T>):Promise<T>{
 checkSignal(parent)
 const controller=new AbortController()
 const onParentAbort=()=>controller.abort(cancelled())
 parent?.addEventListener('abort',onParentAbort,{once:true})
 const deadline=setTimeout(()=>controller.abort(timedOut()),PREPARATION_TIMEOUT_MS)
 try{
  if(parent?.aborted)onParentAbort()
  checkSignal(controller.signal)
  const result=await work(controller.signal)
  checkSignal(controller.signal)
  return result
 }finally{
  clearTimeout(deadline)
  parent?.removeEventListener('abort',onParentAbort)
 }
}

function loaded(el:HTMLImageElement|HTMLVideoElement,event:string,signal:AbortSignal,start?:()=>void):Promise<void>{
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{
   el.removeEventListener(event,onLoad)
   el.removeEventListener('error',onError)
   signal.removeEventListener('abort',onAbort)
  }
  const onLoad=()=>{cleanup();resolve()}
  const onError=()=>{cleanup();reject(Error('媒体读取失败'))}
  const onAbort=()=>{cleanup();reject(abortReason(signal))}
  // Install listeners before assigning src/currentTime: cached resources and
  // fast event dispatch must not leave an unreachable completion.
  el.addEventListener(event,onLoad)
  el.addEventListener('error',onError)
  signal.addEventListener('abort',onAbort,{once:true})
  if(signal.aborted){onAbort();return}
  try{start?.()}catch(e){cleanup();reject(e)}
 })
}

function encode(canvas:HTMLCanvasElement,type:string,quality:number,signal:AbortSignal):Promise<Blob|null>{
 return new Promise((resolve,reject)=>{
  let settled=false
  const cleanup=()=>signal.removeEventListener('abort',onAbort)
  const onAbort=()=>{
   if(settled)return
   settled=true;cleanup();reject(abortReason(signal))
  }
  signal.addEventListener('abort',onAbort,{once:true})
  if(signal.aborted){onAbort();return}
  try{
   canvas.toBlob(blob=>{
    if(settled)return
    settled=true;cleanup();resolve(blob)
   },type,quality)
  }catch(e){
   if(!settled){settled=true;cleanup();reject(e)}
  }
 })
}

export async function compressImage(file:File,parent?:AbortSignal):Promise<File>{
 checkSignal(parent)
 if(!isImage(file)||file.type==='image/gif'||file.size<500*1024)return file
 try{
  return await prepare(parent,async signal=>{
   let url:string|undefined,img:HTMLImageElement|undefined,canvas:HTMLCanvasElement|undefined
   try{
    url=URL.createObjectURL(file)
    img=new Image()
    await loaded(img,'load',signal,()=>{img!.src=url!})
    checkSignal(signal)
    if(!img.naturalWidth||!img.naturalHeight)throw Error('媒体尺寸无效')
    const scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight))
    canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale))
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale))
    const ctx=canvas.getContext('2d')
    if(!ctx)throw Error('媒体编码不可用')
    ctx.drawImage(img,0,0,canvas.width,canvas.height)
    const type=file.type==='image/png'?'image/png':'image/jpeg'
    const blob=await encode(canvas,type,.82,signal)
    return blob&&blob.size<file.size?new File([blob],file.name,{type,lastModified:file.lastModified}):file
   }finally{
    try{img?.removeAttribute?.('src')}catch{}
    try{if(canvas){canvas.width=0;canvas.height=0}}catch{}
    try{if(url!==undefined)URL.revokeObjectURL(url)}catch{}
   }
  })
 }catch(e){
  if(interrupted(e))throw e
  // Preserve the existing fallback for ordinary decoding/encoder failures.
  return file
 }
}

export async function getVideoThumbnail(file:File,parent?:AbortSignal):Promise<Blob|null>{
 checkSignal(parent)
 if(!isVideo(file))return null
 try{
  return await prepare(parent,async signal=>{
   let url:string|undefined,video:HTMLVideoElement|undefined,canvas:HTMLCanvasElement|undefined
   try{
    url=URL.createObjectURL(file)
    video=document.createElement('video')
    video.muted=true;video.preload='metadata'
    await loaded(video,'loadedmetadata',signal,()=>{video!.src=url!})
    checkSignal(signal)
    if(!Number.isFinite(video.duration)||!video.videoWidth||!video.videoHeight)return null
    const at=Math.min(.5,Math.max(0,video.duration/2))
    if(Math.abs(video.currentTime-at)>0.001)await loaded(video,'seeked',signal,()=>{video!.currentTime=at})
    if(video.readyState<2)await loaded(video,'loadeddata',signal)
    checkSignal(signal)
    const scale=Math.min(1,640/video.videoWidth)
    canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(video.videoWidth*scale))
    canvas.height=Math.max(1,Math.round(video.videoHeight*scale))
    const ctx=canvas.getContext('2d')
    if(!ctx)throw Error('媒体编码不可用')
    ctx.drawImage(video,0,0,canvas.width,canvas.height)
    return await encode(canvas,'image/jpeg',.8,signal)
   }finally{
    try{video?.pause?.();video?.removeAttribute?.('src');video?.load?.()}catch{}
    try{if(canvas){canvas.width=0;canvas.height=0}}catch{}
    try{if(url!==undefined)URL.revokeObjectURL(url)}catch{}
   }
  })
 }catch(e){
  if(interrupted(e))throw e
  return null
 }
}
