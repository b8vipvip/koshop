// Only one active bounded status sweep per owned view. A lexical identity
// cursor survives deletions of committed rows and rotates past retained rows.
export function createSellerPendingStatusSweep(now = () => performance.now()) {
  let owner = '',cursor = '',active = null,nextBackground = 0
  const archived = new Set()
  return {
    begin(view, background = false) {
      if (owner !== view) {
        owner=view;cursor='';active=null;nextBackground=0;archived.clear()
      }
      const started=now()
      if(active || (background && started<nextBackground)) return null
      const token={}
      active=token
      nextBackground=started+15000
      const deadline=started+12000
      const current=()=>active===token&&owner===view
      return {
        select(records) {
          const sorted=records.filter(r=>!archived.has(r.requestId)).sort((a,b)=>a.requestId<b.requestId?-1:a.requestId>b.requestId?1:0)
          const start=sorted.findIndex(r=>r.requestId>cursor)
          const index=start<0?0:start
          return [...sorted.slice(index),...sorted.slice(0,index)].slice(0,20)
        },
        advance(record) {
          if(current())cursor=record.requestId
        },
        rememberArchived(record) {
          if(!current())return
          archived.add(record.requestId)
          // Archive status is immutable. Avoid querying the same old fence
          // repeatedly, while keeping the in-view bookkeeping bounded.
          if(archived.size>256)archived.delete(archived.values().next().value)
        },
        remaining() { return current()?Math.max(0,deadline-now()):0 },
        finish() { if(current())active=null },
      }
    },
  }
}
