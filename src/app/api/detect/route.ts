import {inspect,video} from '@/lib/detect';
export async function POST(req:Request){
 const raw=await req.text();if(raw.length>500)return Response.json({error:'Nome demasiado longo.'},{status:400});
 const path=raw.trim();if(!path)return Response.json({error:'Introduz o nome de um ficheiro.'});
 const file=inspect(video.test(path)?path:path+'.mkv');
 if(file.ignored||/\.(srt|ass|txt|nfo|zip|torrent)$/i.test(path))return Response.json({error:'Ficheiro ignorado: extra, formato inválido ou numeração ambígua.'});
 const {season,episode,quality,title}=file;
 if(season!==undefined&&episode===undefined)return Response.json({error:`Temporada ${season} detetada. Falta o número do episódio. Exemplo: Season ${season}/03.mkv`});
 if(episode!==undefined&&season===undefined)return Response.json({error:`Episódio ${episode} detetado. Inclui a pasta da temporada para confirmar o ficheiro.`});
 if(!title&&season===undefined)return Response.json({error:'Não foi possível identificar o título.'});
 return Response.json({title:title||'Sem título',season,episode,quality:quality||'Desconhecida'});
}