export function formatMinutes(minutes: number) {
  const total = Math.max(0, Math.round(minutes))
  if (total < 60) return `${total}m`
  const hours = Math.floor(total / 60)
  const rest = total % 60
  return rest ? `${hours}h${rest}m` : `${hours}h`
}

export function formatMinutesLong(minutes: number) {
  const total = Math.max(0, Math.round(minutes))
  if (total < 60) return `${total} minute${total === 1 ? '' : 's'}`
  const hours = Math.floor(total / 60)
  const rest = total % 60
  const hourPart = `${hours} hour${hours === 1 ? '' : 's'}`
  return rest ? `${hourPart} ${rest} minute${rest === 1 ? '' : 's'}` : hourPart
}

export function pacing(minutes: number, tired: boolean, elapsed=0, struggling=false) {
  const remaining = Math.max(0, minutes-Math.ceil(elapsed))
  const focus = tired || struggling ? 25 : 50
  const phases: {study:number;pause:number}[] = []
  let left = remaining
  while (left>0) {
    const study = Math.min(left,focus)
    left -= study
    const pause = left ? Math.min(left,focus===25 ? 5 : 10) : 0
    left -= pause
    phases.push({study,pause})
  }
  const next = phases[0]?.study ?? 0
  return {remaining,phases,next,steps:next===0?0:Math.min(tired || struggling ? 1 : 3,Math.max(1,Math.floor(next/15)))}
}
