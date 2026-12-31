import type { Metadata, Viewport } from 'next';
import './globals.css';
import '../styles/custom-theme.css';
import { Providers } from '@/components/providers';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: {
    default: `${BRAND.fullTitle} - ${BRAND.tagline}`,
    template: `%s - ${BRAND.fullTitle}`,
  },
  description: BRAND.description,
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: BRAND.fullTitle,
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/favicon.ico?v=3', sizes: 'any' },
      { url: '/icons/brand-logo.svg?v=3', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png?v=3', sizes: '192x192', type: 'image/png' },
    ],
    shortcut: [{ url: '/favicon.ico?v=3' }],
    apple: [{ url: '/icons/apple-touch-icon.png?v=3', sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  themeColor: BRAND.themeColor.dark,
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/* 首屏前同步主题 + 老旧 Android TV WebView（Chromium 66~115）API 兼容补丁 */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{if(typeof globalThis==='undefined'){window.globalThis=window;}if(typeof window.queueMicrotask!=='function'){window.queueMicrotask=function(cb){Promise.resolve().then(cb);};}if(!Object.fromEntries){Object.fromEntries=function(it){var o={};if(it){for(var i=0;i<it.length;i++){var p=it[i];if(p&&p.length>=2)o[p[0]]=p[1];}}return o;};}if(!Array.prototype.flat){Array.prototype.flat=function(d){var depth=d===undefined?1:Number(d)||0;return depth>0?Array.prototype.reduce.call(this,function(a,v){return a.concat(Array.isArray(v)?v.flat(depth-1):v);},[]):Array.prototype.slice.call(this);};}if(!Array.prototype.flatMap){Array.prototype.flatMap=function(fn,t){return this.map(fn,t).flat(1);};}if(!Object.hasOwn){Object.hasOwn=function(o,k){return Object.prototype.hasOwnProperty.call(o,k);};}if(!Array.prototype.at){Array.prototype.at=function(n){n=Math.trunc(n)||0;if(n<0)n+=this.length;return(n<0||n>=this.length)?undefined:this[n];};}if(!String.prototype.at){String.prototype.at=function(n){n=Math.trunc(n)||0;if(n<0)n+=this.length;return(n<0||n>=this.length)?undefined:this.charAt(n);};}if(!String.prototype.replaceAll){String.prototype.replaceAll=function(s,r){return s instanceof RegExp?this.replace(s,r):this.split(String(s)).join(String(r));};}if(!Promise.allSettled){Promise.allSettled=function(ps){return Promise.all(Array.prototype.map.call(ps,function(p){return Promise.resolve(p).then(function(v){return{status:'fulfilled',value:v};},function(e){return{status:'rejected',reason:e};});}));};}if(!Promise.any){Promise.any=function(ps){return new Promise(function(res,rej){var arr=Array.from(ps||[]),n=arr.length,errs=[],rem=n;if(!n)return rej(new Error('All promises were rejected'));arr.forEach(function(p,i){Promise.resolve(p).then(res,function(e){errs[i]=e;if(--rem===0)rej(errs[0]||new Error('All promises were rejected'));});});});};}if(typeof structuredClone!=='function'){window.structuredClone=function(v){return v===undefined?undefined:JSON.parse(JSON.stringify(v));};}if(typeof AbortSignal!=='undefined'&&typeof AbortController!=='undefined'){if(!AbortSignal.prototype.throwIfAborted){AbortSignal.prototype.throwIfAborted=function(){if(this.aborted){throw this.reason!==undefined?this.reason:new DOMException('Aborted','AbortError');}};}if(!AbortSignal.timeout){AbortSignal.timeout=function(ms){var c=new AbortController();setTimeout(function(){try{c.abort();}catch(e){}},ms);return c.signal;};}if(!AbortSignal.any){AbortSignal.any=function(list){var c=new AbortController();for(var i=0;i<list.length;i++){var s=list[i];if(!s)continue;if(s.aborted){c.abort(s.reason);return c.signal;}s.addEventListener('abort',function(){try{c.abort();}catch(e){}},{once:true});}return c.signal;};}}if(typeof crypto!=='undefined'&&!crypto.randomUUID){crypto.randomUUID=function(){return'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(ch){var r=Math.random()*16|0;var v=ch==='x'?r:(r&0x3|0x8);return v.toString(16);});};}var fg=document.createElement('div');fg.style.cssText='display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden';fg.appendChild(document.createElement('div'));fg.appendChild(document.createElement('div'));document.documentElement.appendChild(fg);var fgOk=fg.scrollHeight===1;fg.remove();if(!fgOk){document.documentElement.dataset.noFlexGap='1';}var t=localStorage.getItem('libretv-theme')||'dark';var d=t==='dark'||(t==='system'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);}catch(e){}})()",
          }}
        />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
