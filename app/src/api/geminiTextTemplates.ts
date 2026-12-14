import {freezeGeminiTemplate,geminiRequestTemplate,type GeminiCacheTemplate} from './geminiCacheTemplate';
import {geminiCacheRoute,type GeminiCacheEndpoint} from './geminiCacheState';

// 只暂存四条最近准备的系统／函数模板，不保存用户正文、不落盘、不发起网络请求。
const recent=new Map<string,{at:number;template:GeminiCacheTemplate}>();
export function rememberGeminiTextTemplate(endpoint:GeminiCacheEndpoint,model:string,request:Record<string,unknown>) {
  let scope:string;try{scope=geminiCacheRoute(endpoint,model).routeDigest;}catch{return;}
  let template:GeminiCacheTemplate;
  try{template=freezeGeminiTemplate(geminiRequestTemplate(request));}catch{recent.delete(scope);return;}
  recent.delete(scope);recent.set(scope,{at:Date.now(),template});
  if(recent.size>4)recent.delete(recent.keys().next().value!);
}
export function recentGeminiTextTemplate(endpoint:GeminiCacheEndpoint,model:string):GeminiCacheTemplate|undefined {
  const scope=geminiCacheRoute(endpoint,model).routeDigest,value=recent.get(scope);
  if(!value)return;
  if(Date.now()-value.at>300000||Date.now()<value.at){recent.delete(scope);return;}
  return structuredClone(value.template);
}
