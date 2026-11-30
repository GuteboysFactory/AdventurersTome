export const mapPlaceKinds = Object.freeze({
  settlement: {label:'Village or town', anonymous:'Unknown settlement'},
  ruin: {label:'Ruin', anonymous:'Unknown ruin'},
  cave: {label:'Cave', anonymous:'Unknown cave'},
  other: {label:'Other place', anonymous:'Unknown place'}
});

export function mapPlaceKind(note) {
  const explicit=note?.flags?.['adventurers-tome']?.mapPlaceKind;
  if (Object.hasOwn(mapPlaceKinds,explicit)) return explicit;
  const icon=String(note?.texture?.src??'').split(/[?#]/,1)[0].split('/').at(-1).replace(/\.[^.]+$/,'').toLowerCase();
  if (['village','city','town','hamlet','settlement'].includes(icon)) return 'settlement';
  if (['ruins','ruin'].includes(icon)) return 'ruin';
  if (icon==='cave') return 'cave';
  return 'other';
}

export function mapPlaceNameUnknown(note, name) {
  if (note?.flags?.['adventurers-tome']?.mapNameUnknown) return true;
  const kind=mapPlaceKind(note), label=String(name??'').trim().toLowerCase();
  return label===mapPlaceKinds[kind].anonymous.toLowerCase() ||
    (kind==='ruin'&&['ruin','ruins'].includes(label)) || (kind==='cave'&&label==='cave');
}
