import {dayNumber,studyDayKey,type TargetSchedule} from './reviews.ts'

export function retentionSlot(targets:{id:string}[],schedules:ReadonlyMap<string,TargetSchedule>,near:Set<string>,today:string,hour:number,minutes:number){
  const day=dayNumber(today)
  const scores=new Map<string,number>()
  for(const {id} of targets){
    const s=schedules.get(id)
    if(!s?.lastAt||!s.dueKey)continue
    const age=day-dayNumber(studyDayKey(s.lastAt,hour))
    if(age<=0){
      if(s.retainedDays)return 'Retention: delayed work already covered today. Do not require another slot.'
      continue
    }
    const overdue=day-dayNumber(s.readiness?.examDueKey??s.dueKey)
    if(overdue<0&&age<7)continue
    scores.set(id,(overdue>=0?100+Math.min(60,5*overdue):0)+(s.status==='missed'?60:s.status==='assisted'?40:Math.min(50,2*age))+(near.has(id)?20:0))
  }
  const candidates=[...scores].sort(([a,x],[b,y])=>y-x||a.localeCompare(b)).slice(0,3)
  if(!candidates.length||minutes<5)return 'Retention: no eligible slot today.'
  const duration=Math.max(1,Math.min(45,Math.round(minutes/6)))
  return `Retention: propose one ${duration} min old-material check today from ranked target IDs ${candidates.map(([id])=>id).join(', ')}. Prefer blank-page recall on short days, transfer on long days. Respect pasted work, explicit skips and urgent exam triage; explain any omission. Never infer credit.`
}
