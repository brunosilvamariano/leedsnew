import Image from "next/image";
import s from "./entry.module.css";

export function EntryShowcase() {
  return (
    <section className={s.story} aria-label="Conheça o BizPeek">
      <header className={s.storyHeader}>
        <strong>BIZPEEK WORKSPACE</strong>
      </header>

      <div className={s.heroBrand}>
        <div className={s.heroLogo}>
          <Image
            src="/logo/bizpeek-logo.png"
            alt="BizPeek"
            width={1254}
            height={1254}
            priority
          />
          <Image
            className={s.heroLogoIce}
            src="/logo/bizpeek-logo.png"
            alt=""
            aria-hidden="true"
            width={1254}
            height={1254}
            priority
          />
        </div>
        <p>Prospecção inteligente e gestão comercial.</p>
      </div>
    </section>
  );
}
