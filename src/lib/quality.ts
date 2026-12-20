// Use explicit release labels, not the forum or file size.
const fullHD = /(?:^|[^a-z0-9])(?:1080[ ._-]*[pр](?:24|25|30|50|60)?|full[ ._-]*hd|fhd|1920\s*[x×х*]\s*1080p?)(?![a-z0-9])/i;
const other = /(?:^|[^a-z0-9])(?:(?:360|480|540|576|720|900|1440|2160|4320)[pi]?|1080[ ._-]*i|[248]k|uhd|ultra[ ._-]*hd|\d{3,4}\s*[x×х*]\s*(?:360|480|540|576|720|900|1440|2160|4320)[pi]?)(?![a-z0-9])/i;
export function is1080(title: string, file = '') {
  const label = `${title} ${file}`;
  return fullHD.test(label) && !other.test(label);
}
export function bySeeds(a: {seeds: number}, b: {seeds: number}) {
  return (b.seeds || 0) - (a.seeds || 0);
}
