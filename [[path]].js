const json = (data, status=200) => new Response(JSON.stringify(data), {status, headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const normalizeArabic = s => (s||"").normalize("NFKC").replace(/[\u064B-\u065F\u0670\u0640]/g,"").replace(/[أإآ]/g,"ا").replace(/ى/g,"ي").replace(/ؤ/g,"و").replace(/ئ/g,"ي").replace(/ة/g,"ه").toLowerCase().trim();
const safeName = s => (s||"book").replace(/[^\p{L}\p{N}._-]+/gu,"-").slice(0,100);
export async function onRequest({request, env}) {
  const url=new URL(request.url), path=url.pathname;
  try {
    if(path==="/api/health") return json({ok:true,service:"al-maktaba-al-sharia",storage:"R2",database:"D1"});
    if(path==="/api/books" && request.method==="GET"){
      const q=(url.searchParams.get("q")||"").trim(), category=(url.searchParams.get("category")||"").trim();
      let sql="SELECT id,title,author,category,file_type,created_at FROM books WHERE 1=1",args=[];
      if(q){sql+=" AND (title LIKE ? OR author LIKE ?)";args.push(`%${q}%`,`%${q}%`);}
      if(category){sql+=" AND category=?";args.push(category);}
      sql+=" ORDER BY created_at DESC LIMIT 100";
      const rows=await env.DB.prepare(sql).bind(...args).all();
      const counts=await env.DB.prepare("SELECT COUNT(*) AS total FROM books").first();
      const pages=await env.DB.prepare("SELECT COUNT(*) AS total FROM book_pages").first();
      return json({books:rows.results||[],total:counts?.total||0,pages:pages?.total||0});
    }
    if(path==="/api/search" && request.method==="GET"){
      const q=(url.searchParams.get("q")||"").trim();
      if(q.length<2) return json({results:[]});
      const terms=normalizeArabic(q).split(/\s+/).filter(Boolean).slice(0,8);
      // LIKE-based fallback keeps Arabic normalization consistent in this starter.
      const clauses=terms.map(()=>"(p.normalized_text LIKE ?)");
      const stmt=`SELECT b.title,b.author,b.category,p.page_no,p.text FROM book_pages p JOIN books b ON b.id=p.book_id WHERE ${clauses.join(" AND ")} LIMIT 30`;
      const rows=await env.DB.prepare(stmt).bind(...terms.map(t=>`%${t}%`)).all();
      return json({results:(rows.results||[]).map(r=>({title:r.title,author:r.author,category:r.category,page_no:r.page_no,snippet:(r.text||"").slice(0,650)}))});
    }
    if(path==="/api/books" && request.method==="POST"){
      const token=request.headers.get("X-Admin-Token")||"";
      if(!env.ADMIN_TOKEN || token!==env.ADMIN_TOKEN) return json({error:"رمز الإدارة غير صحيح."},401);
      const form=await request.formData(), file=form.get("file");
      if(!(file instanceof File)) return json({error:"لم يتم إرسال ملف."},400);
      const ext=(file.name.split(".").pop()||"").toLowerCase();
      if(!["pdf","epub","txt"].includes(ext)) return json({error:"الصيغ المسموحة PDF وEPUB وTXT."},415);
      if(file.size>20*1024*1024) return json({error:"الحد الأقصى للملف في هذا الإصدار 20 ميجابايت."},413);
      const id=crypto.randomUUID(), objectKey=`books/${id}/${safeName(file.name)}`;
      await env.BOOKS.put(objectKey,file.stream(),{httpMetadata:{contentType:file.type||"application/octet-stream"}});
      const title=String(form.get("title")||file.name).slice(0,250), author=String(form.get("author")||"").slice(0,200), category=String(form.get("category")||"أخرى").slice(0,100);
      await env.DB.prepare("INSERT INTO books (id,title,author,category,file_type,object_key,created_at,status) VALUES (?,?,?,?,?,?,datetime('now'),'uploaded')").bind(id,title,author,category,ext,objectKey).run();
      if(ext==="txt"){
        const text=await file.text();
        const chunks=text.split(/\f|\n{3,}/).map(x=>x.trim()).filter(Boolean);
        const pages=chunks.length?chunks:[text];
        for(let i=0;i<pages.length;i++){
          const page=pages[i].slice(0,12000);
          await env.DB.prepare("INSERT INTO book_pages (book_id,page_no,text,normalized_text) VALUES (?,?,?,?)").bind(id,i+1,page,normalizeArabic(page)).run();
        }
        await env.DB.prepare("UPDATE books SET status='indexed' WHERE id=?").bind(id).run();
      }
      return json({ok:true,id,message:ext==="txt"?"تم رفع الكتاب وفهرسة نصه.":"تم حفظ الملف. استخراج النصوص وOCR لهذه الصيغة سيُضاف في مرحلة المعالجة التالية."},201);
    }
    return json({error:"المسار غير موجود."},404);
  } catch(e) {
    return json({error:"حدث خطأ في الخادم.",detail:String(e?.message||e)},500);
  }
}