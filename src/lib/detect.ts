export type MediaFile={name:string;size:number}
export const video=/\.(?:mkv|mp4|m4v|avi|m2ts|ts|mov|wmv|flv|webm|mpg|mpeg)$/i
const extra=/(?:^|[\s._/\\-])(?:samples?|proof|trailers?|extras?|bonus|featurettes?|teaser|promo|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes)(?=$|[\s._/\\-])/i
const sx=/(?:^|[^a-z0-9])(?:s(?:eason)?|t(?:emporada)?|staffel|сезон|sezon)[\s:._-]*(\d{1,2})(?!\d)/gi
const pair=/(?:^|[^a-z0-9])(?:s(?:eason)?|t(?:emporada)?|staffel|сезон|sezon)[\s:._-]*(\d{1,2})[\s._-]*(?:e(?:p(?:is[oó]dio|isode)?)?|cap(?:itulo)?|серия)[\s:._-]*(\d{1,4})(?!\d)|(?:^|[^a-z0-9])(\d{1,2})x(\d{1,4})(?!\d)/i
function seasonInfo(text:string){
 const all=Array.from(text.matchAll(sx),x=>+x[1]);const reversed=text.match(/(?:^|\D)(\d{1,2})\s*(?:ª|a|th|st|nd|rd|-й)?\s*(?:сезон|temporada|season)(?![a-z])/i);if(reversed)all.push(+reversed[1]); const p=text.match(pair); if(p)all.push(+(p[1]??p[3]));
 const multi=new Set(all).size>1||/(?:seasons?|temporadas?|\bs|сезоны?)\s*\d{1,2}\s*(?:-|–|to|a|&)\s*(?:s|t)?\d{1,2}(?!\d)/i.test(text)
 return {multi,season:multi?undefined:all[0] as number|undefined}
}
export function inspect(path:string,pack=''){
 const parts=path.trim().split(/[\\/]/); const name=parts.pop()||'';const base=name.replace(video,'');const p=base.match(pair);
 const info=seasonInfo(base), context=seasonInfo(pack);const folders=parts.map(seasonInfo).reverse();const folder=folders.find(x=>x.season!==undefined)?.season;
 const explicit=info.season??folder; const season=explicit??context.season;
 const e=base.match(/(?:^|[^a-z0-9])(?:e(?:p(?:is[oó]dio|isode)?)?|cap(?:itulo)?|серия)[\s:._-]*(\d{1,4})(?!\d)/i);
 const simple=base.match(/^(?:\[)?(\d{1,3})(?:\]|$|[ _-]|\.(?!\d))|(?:\s-\s|\[)(\d{1,3})(?=\]|$|\s|\.)|(?:^|[^a-z0-9])(?:s|t)\d{1,2}[ ._-]+(\d{1,3})(?![a-z0-9])/i);
 const raw=p?.[2]??p?.[4]??e?.[1]??simple?.[1]??simple?.[2]??simple?.[3];const episode=raw===undefined?undefined:+raw;
 const conflict=info.multi||(folder!==undefined&&info.season!==undefined&&folder!==info.season)||(context.season!==undefined&&explicit!==undefined&&context.season!==explicit);
 const ignored=!video.test(name)||extra.test(path)||conflict||/(?:e|ep)\d{1,4}(?:e\d|\s*-\s*e?\d{1,3}(?!\d|p))/i.test(base);
 const quality=base.match(/(?:2160|1080|720|480)p|4k|uhd|fhd/i)?.[0]||'';
 const title=(parts[0]&&seasonInfo(parts[0]).season===undefined?parts[0]:base).split(/(?:^|[ ._\-[(])(?:(?:s(?:eason)?|t(?:emporada)?|ep?|epis[oó]dio|episode)[ ._-]*\d|\d{1,2}x\d|(?:19|20)\d{2}\b|(?:2160|1080|720|480)p|bluray|web-dl)/i)[0].replace(/[._]/g,' ').replace(/\s+-\s*\d+$/,'').trim();
 return {name,title,season,episode,quality,ignored,explicit}
}
export function episodes(files:MediaFile[],pack=''){
 const parsed=files.map((f,fileIdx)=>({...inspect(f.name,pack),fileIdx,size:f.size})).filter(f=>!f.ignored);
 const hasSeason=parsed.some(f=>f.explicit!==undefined);
 return parsed.filter(f=>f.episode!==undefined&&(!hasSeason||f.season!==undefined));
}
export function selectEpisode(files:MediaFile[],season?:number,episode?:number,pack=''){
 if(episode===undefined)return null;
 const hits=episodes(files,pack).filter(f=>f.episode===episode&&(season===undefined||f.season===season));
 return hits.length===1?hits[0]:null
}
export function selectMovie(files:MediaFile[]){
 const hits=files.map((f,fileIdx)=>({...inspect(f.name),size:f.size,fileIdx})).filter(f=>!f.ignored);
 if(hits.length!==1)return null;const f=hits[0];return f.season!==undefined||(/(?:^|[^a-z0-9])(?:ep?|episode|episódio)[ ._-]*\d+/i.test(f.name))?null:f
}
