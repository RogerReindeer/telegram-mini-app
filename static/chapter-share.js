/* A chapter link identifies a route, never a private source or entitlement. */
(function () {
  const button = document.querySelector("[data-chapter-share]");
  if (!button) return;
  const url=button.dataset.chapterShare;
  let overlay;
  function close() { if (overlay) overlay.hidden=true; button.focus(); }
  button.addEventListener("click",function () {
    if (!overlay) {
      overlay=document.createElement("div");
      overlay.className="zb-share-overlay";
      overlay.innerHTML='<section class="zb-share-sheet" role="dialog" aria-modal="true" aria-label="Поделиться главой"><header><strong>Поделиться главой</strong><button type="button" data-share-close aria-label="Закрыть">×</button></header><label>Ссылка на главу<input type="url" readonly data-share-url></label><div class="zb-share-actions"><button type="button" data-share-copy>Копировать ссылку</button><button type="button" data-share-telegram>В Telegram</button></div><p data-share-status aria-live="polite"></p></section>';
      document.body.appendChild(overlay);
      const input=overlay.querySelector("[data-share-url]");
      input.value=url;
      overlay.querySelector("[data-share-close]").addEventListener("click",close);
      overlay.addEventListener("click",event=>{if(event.target===overlay)close();});
      overlay.querySelector("[data-share-copy]").addEventListener("click",async()=>{
        const status=overlay.querySelector("[data-share-status]");
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
          else { input.focus(); input.select(); if(!document.execCommand("copy"))throw Error(); }
          status.textContent="Ссылка скопирована";
        } catch (_) { input.focus(); input.select(); status.textContent="Выделите и скопируйте ссылку."; }
      });
      overlay.querySelector("[data-share-telegram]").addEventListener("click",()=>{
        const target="https://t.me/share/url?url="+encodeURIComponent(url);
        if(window.Telegram?.WebApp?.openTelegramLink) window.Telegram.WebApp.openTelegramLink(target);
        else window.open(target,"_blank","noopener,noreferrer");
      });
      overlay.addEventListener("keydown",event=>{if(event.key==="Escape")close();});
    }
    overlay.hidden=false;
    overlay.querySelector("[data-share-copy]").focus();
  });
})();
