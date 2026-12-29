'use strict';
function guideChapters(markdown) {
  const chapters=[];
  let fence='',chapter;
  for(const line of markdown.replace(/\r/g,'').split('\n')){
    const heading=!fence&&/^(#{1,6})\s+(.+)$/.exec(line);
    if(heading){
      chapter={title:heading[2].replace(/\s+#+$/,''),lines:[]};
      chapters.push(chapter);
      continue;
    }
    if(!chapter&&!line.trim())continue;
    if(!chapter){chapter={title:'使用说明',lines:[]};chapters.push(chapter);}
    const delimiter=/^\s*(```|~~~)/.exec(line)?.[1];
    if(delimiter)fence=fence===delimiter?'':fence||delimiter;
    chapter.lines.push(line);
  }
  return chapters.map(({title,lines})=>({title,body:lines.join('\n').trim()}));
}

function guideText(parent,text,query){
  const plain=(node,s)=>{
    let offset=0;
    if(query){
      const lower=s.toLowerCase();
      for(let i=lower.indexOf(query);i>=0;i=lower.indexOf(query,offset)){
        node.append(s.slice(offset,i),el('mark',{},s.slice(i,i+query.length)));
        offset=i+query.length;
      }
    }
    node.append(s.slice(offset));
  };
  const inline=(node,s)=>{
    const tokens=/\*\*([^*\n]+)\*\*|\x60([^\x60\n]+)\x60|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;
    let pos=0;
    for(const token of s.matchAll(tokens)){
      plain(node,s.slice(pos,token.index));
      const child=token[1]?el('strong'):token[2]?el('code'):el('a',{href:token[4],target:'_blank',rel:'noopener noreferrer'});
      plain(child,token[1]||token[2]||token[3]);node.append(child);
      pos=token.index+token[0].length;
    }
    plain(node,s.slice(pos));
  };
  let pre,list;
  for(const line of text.split('\n')){
    if(/^\s*(\x60{3}|~~~)/.test(line)){
      if(pre)pre=null;
      else {pre=el('pre');parent.append(pre);}
      list=null;continue;
    }
    if(pre){plain(pre,line+'\n');continue;}
    const item=/^\s*([-*+]|\d+\.)\s+(.*)/.exec(line);
    if(item){
      const tag=/\d/.test(item[1])?'ol':'ul';
      if(list?.localName!==tag){list=el(tag);parent.append(list);}
      const li=el('li');inline(li,item[2]);list.append(li);continue;
    }
    list=null;
    if(line.trim()){const p=el('p');inline(p,line);parent.append(p);}
  }
}

function renderChapters(box,chapters,q,expanded){
  const matches=chapters.filter(c=>!q||(c.title+'\n'+c.body).toLowerCase().includes(q));
  const list=matches.map((chapter,i)=>{
    const key=chapter.title;
    const title=el('summary');
    const text=el('div',{class:'guide-body'});
    const heading=el('span');guideText(heading,key,q);title.append(heading);
    const open=q?matches.length<8||i===0:(expanded.has(key)?expanded.get(key):i===0);
    const node=el('details',{open},title,text);
    function display(){
      if(node.open&&!text.hasChildNodes())guideText(text,chapter.body,q);
    }
    node.ontoggle=()=>{if(!node.isConnected)return;if(!q)expanded.set(key,node.open);display();};
    display();
    return node;
  });
  box.replaceChildren(...(list.length?list:[miniText('没有匹配的章节，试试其他关键词。')]));
}
