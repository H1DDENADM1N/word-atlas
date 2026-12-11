import { ArrowRight, ArrowUpRight, Check, Lightbulb, RotateCcw, Share2, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { prefetch, useAtlas, useEntry } from "../atlas/context";
import type { Entry, WordRef } from "../atlas/types";
import { play, stopAudio } from "../lib/audio";
import { readEntry } from "../lib/read";
import { burst } from "../lib/burst";
import { haptic, typingFeedback } from "../lib/feedback";
import { cue } from "../lib/sound";
import { currentLocation, go, openWord } from "../lib/router";
import { focusField, restoreField, revealField } from "../lib/keyboard";
import { accepts, spellingsOf } from "../lib/spelling";
import { gap, normalize } from "../lib/text";
import { clampSpellInput, typingDelta } from "../lib/typing";
import { answer, advance, applySpellSetting, buildSession, gradeFor, quizOptions, sanitizeSession, sessionStats } from "../store/session";
import { Rating } from "../store/srs";
import { store, useStore, type ActiveSession, type QuizKind, type Step } from "../store/store";
import { EntryView, Highlight } from "../ui/EntryView";
import { Illustration } from "../ui/Illustration";
import { LookupText } from "../ui/Lookup";
import { Galaxy } from "../galaxy/Galaxy";
import { AmbiencePicker } from "../ui/Ambience";
import { Ring } from "../ui/Ring";
import { Speak } from "../ui/Speak";
import { SpellDiff } from "../ui/SpellDiff";
import { shareSession } from "../ui/shareSession";

function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="learn-error panel" role="alert">
      <p className="eyebrow">加载失败</p>
      <h2>词条暂时没加载出来</h2>
      <p className="muted">请检查网络连接后重试，当前学习进度已安全保存。</p>
      <div className="learn-error-actions">
        <button className="btn btn-primary" onClick={onRetry}>
          <RotateCcw size={17} /> 重试
        </button>
        <button className="btn btn-ghost" onClick={() => go({ page: "today" })}>
          返回今日
        </button>
      </div>
    </div>
  );
}

export function Learn() {
  const atlas = useAtlas();
  const session = useStore((s) => s.progress.session);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const { progress, settings } = store.get();
    if (progress.session) {
      const clean = sanitizeSession(atlas, progress.session);
      if (!clean) {
        const s = buildSession(atlas, { ...progress, session: null }, settings);
        if (!s.steps.length) {
          store.progress((p) => ({ ...p, session: null }));
          go({ page: "today" }, null, true);
          return;
        }
        store.progress((p) => ({ ...p, session: s }));
        return;
      }
      const nextProgress = applySpellSetting(atlas, { ...progress, session: clean }, settings);
      if (nextProgress.session !== progress.session) {
        store.progress((p) => ({ ...p, session: nextProgress.session }));
      }
      return;
    }
    const s = buildSession(atlas, progress, settings);
    if (!s.steps.length) {
      go({ page: "today" }, null, true);
      return;
    }
    store.progress((p) => ({ ...p, session: s }));
  }, [atlas]);

  const ids = useMemo(() => {
    if (!session) return [];
    const fromCurrent = session.steps.slice(Math.max(0, session.index)).map((s) => s.id);
    const all = session.steps.map((s) => s.id);
    return [...new Set([...fromCurrent, ...all])].filter((id) => atlas.byId.has(id));
  }, [atlas, session?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ids.length) return;
    let live = true;
    setReady(false);
    setLoadError(false);
    // Load the active chunk before rendering, the rest in the background.
    prefetch(atlas, ids.slice(0, 6))
      .then((loaded) => {
        if (!live) return;
        if (!loaded[0]) {
          setLoadError(true);
          return;
        }
        setReady(true);
        void prefetch(atlas, ids.slice(6));
      })
      .catch(() => {
        if (live) setLoadError(true);
      });
    return () => {
      live = false;
    };
  }, [atlas, ids, attempt]);

  useEffect(() => () => stopAudio(), []);

  if (session && (session.finished || session.index >= session.steps.length)) return <Summary session={session} />;
  if (loadError) {
    return (
      <div className="learn learn-loading">
        <LoadError
          onRetry={() => {
            setLoadError(false);
            setAttempt((a) => a + 1);
          }}
        />
      </div>
    );
  }
  if (!session || !ready || !atlas.byId.has(session.steps[session.index].id)) {
    return (
      <div className="learn learn-loading">
        <span className="spinner" />
      </div>
    );
  }
  return <Runner session={session} />;
}

function Runner({ session }: { session: ActiveSession }) {
  const [stepRetry, setStepRetry] = useState(0);
  const step = session.steps[session.index];
  const total = session.steps.length;
  const exit = () => {
    stopAudio();
    go({ page: "today" });
  };
  const retryStep = () => setStepRetry((k) => k + 1);
  return (
    <div className="learn">
      <header className="learn-top">
        <button className="icon-btn" onClick={exit} aria-label="暂停学习，返回今日">
          <X size={22} />
        </button>
        <div className="learn-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={session.index}>
          <span style={{ width: `${(session.index / total) * 100}%` }} />
        </div>
        <span className="learn-count">
          {session.index + 1}
          <small>/{total}</small>
        </span>
        <AmbiencePicker />
      </header>
      <main className={`learn-stage ${step.kind === "intro" ? "is-intro" : "is-quiz"}`} key={`${session.id}-${session.index}-${stepRetry}`}>
        {step.kind === "intro" ? (
          <Intro step={step} onRetry={retryStep} />
        ) : (
          <Quiz step={step as Step & { kind: QuizKind }} session={session} onRetry={retryStep} />
        )}
      </main>
    </div>
  );
}

function useStepTimer() {
  const t = useRef(performance.now());
  return () => (performance.now() - t.current) / 1000;
}

function Intro({ step, onRetry }: { step: Step; onRetry: () => void }) {
  const atlas = useAtlas();
  const { entry, error } = useEntry(step.id);
  const settings = useStore((s) => s.settings);
  const elapsed = useStepTimer();
  useEffect(() => {
    if (!entry) return;
    // The word, then whichever examples 我的 → 自动播放 has switched on.
    void readEntry(atlas, entry, entry, settings.accent, {
      word: settings.autoplay,
      daily: settings.autoplayEx,
      ielts: settings.autoplayEx2,
      dailyRate: settings.exRateDaily,
      ieltsRate: settings.exRateIelts,
    });
  }, [entry, atlas, settings.autoplay, settings.accent, settings.autoplayEx, settings.autoplayEx2, settings.exRateDaily, settings.exRateIelts]);
  const next = useCallback(() => {
    stopAudio();
    if (store.get().settings.sfx) void cue("flip");
    haptic("click");
    advance(elapsed());
  }, [elapsed]);
  useKeys(entry ? { Enter: next, " ": next } : {});
  if (error) return <LoadError onRetry={onRetry} />;
  if (!entry) return <span className="spinner" />;
  return (
    <div className="intro">
      <p className="stage-label">
        <span className="dot dot-new" /> 认识新词
      </p>
      <EntryView entry={entry} mode="intro" />
      <footer className="learn-actions">
        <button className="btn btn-primary btn-xl" onClick={next} autoFocus>
          继续 <ArrowRight size={20} />
        </button>
        <span className="hint-keys">
          <kbd>Enter</kbd> 继续
        </span>
      </footer>
    </div>
  );
}

const KIND_LABEL: Record<QuizKind, string> = {
  meaning: "选择词义",
  picture: "看图，补全这句话",
  listen: "听发音，选单词",
  spell: "拼出这个词",
};

function Quiz({ step, session, onRetry }: { step: Step & { kind: QuizKind }; session: ActiveSession; onRetry: () => void }) {
  const atlas = useAtlas();
  const ref = atlas.byId.get(step.id)!;
  const missing = !atlas.byId.has(step.id);
  const { entry, error } = useEntry(step.id);
  const settings = useStore((s) => s.settings);
  const pending = session.pending;
  const elapsed = useStepTimer();
  const [hints, setHints] = useState(0);
  // Stored options can be stale; quizOptions always puts the answer back and
  // refills to four, so a question can never lose its own correct choice.
  const options = useMemo(
    () => (step.kind === "spell" ? [] : quizOptions(atlas, step).map((id) => atlas.byId.get(id)!).filter(Boolean)),
    [atlas, step],
  );

  const submit = useCallback(
    (value: string, correct: boolean) => {
      if (pending) return;
      const ms = elapsed() * 1000;
      if (correct) {
        const el = document.querySelector<HTMLElement>(step.kind === "spell" ? ".slots" : `[data-option="${value}"]`);
        const r = el?.getBoundingClientRect();
        if (r) burst(r.left + r.width / 2, r.top + r.height / 2);
      }
      if (settings.sfx) void cue(correct ? "correct" : "wrong");
      haptic(correct ? "success" : "error");
      answer(atlas, step, correct, gradeFor(step.kind, correct, ms, hints > 0), value);
      // Answering always says the word; the examples follow if they are on.
      if (entry)
        void readEntry(atlas, entry, ref, settings.accent, {
          word: true,
          daily: settings.autoplayEx,
          ielts: settings.autoplayEx2,
          dailyRate: settings.exRateDaily,
          ieltsRate: settings.exRateIelts,
        });
    },
    [pending, elapsed, settings, atlas, step, hints, entry, ref],
  );

  const next = useCallback(() => {
    stopAudio();
    advance(elapsed());
  }, [elapsed]);

  useEffect(() => {
    if (step.kind === "listen" && entry && !pending) void play(atlas.audio(entry, settings.accent), entry.w, settings.accent);
  }, [step.kind, entry, atlas, settings.accent, pending]);

  const keys: Record<string, () => void> = {};
  if (!missing && !error && entry) {
    if (pending) {
      keys.Enter = next;
      keys[" "] = next;
    } else if (step.kind !== "spell") {
      options.forEach((o, i) => (keys[String(i + 1)] = () => submit(o.id, o.id === ref.id)));
    }
  }
  useKeys(keys);

  // A session can outlive a dataset: never leave the reader on a question
  // whose word or recording is gone.
  if (missing)
    return (
      <div className="quiz quiz-missing">
        <p className="stage-label">这道题已失效</p>
        <p className="muted">这个词不在当前词库里，跳过它继续。</p>
        <button className="btn btn-primary" onClick={next}>
          继续 <ArrowRight size={20} />
        </button>
      </div>
    );
  if (error) return <LoadError onRetry={onRetry} />;
  if (!entry) return <span className="spinner" />;
  const sentence = entry.ex[0] ? gap(entry.ex[0].en, entry.w) : null;

  return (
    <div className={`quiz quiz-${step.kind} ${sentence ? "has-cloze" : ""} ${pending ? (pending.correct ? "is-right" : "is-wrong") : ""}`}>
      <p className="stage-label">
        <span className={`dot ${step.retry ? "dot-retry" : "dot-review"}`} />
        {step.retry ? "错词再练 · " : ""}
        {step.kind === "picture" && !sentence ? "选出对应的单词" : KIND_LABEL[step.kind]}
      </p>

      <section className="prompt">
        {step.kind === "meaning" && (
          <div className="prompt-word">
            <h2 className="headword" lang="en">
              {entry.w}
            </h2>
            <Speak url={atlas.audio(entry, settings.accent)} text={entry.w} accent={settings.accent} label={<span className="ipa">{settings.accent === "us" ? entry.us || entry.uk : entry.uk || entry.us}</span>} />
          </div>
        )}
        {step.kind === "picture" && (
          <div className="prompt-picture">
            <Illustration src={atlas.img(entry)} word={entry.w} topic={ref.topic} eager />
            <p className="cloze" lang="en">
              {sentence ? (
                <>
                  {/* Both halves stay tappable, so a word you do not know can be
                      looked up without leaving the question. */}
                  <LookupText text={sentence.before} />
                  <span className="blank">{pending ? sentence.hidden : "　　　"}</span>
                  <LookupText text={sentence.after} />
                </>
              ) : (
                entry.senses[0].zh
              )}
            </p>
            {/* The translation completes the sentence, but it must not be
                *added* on answering: one extra line would push the picture and
                the sentence up under the verdict card. It is laid out from the
                start and merely hidden until the blank is filled. */}
            {sentence && (
              <p className={`cloze-zh ${pending ? "" : "is-reserved"}`} aria-hidden={!pending}>
                {entry.ex[0].zh}
              </p>
            )}
          </div>
        )}
        {step.kind === "listen" && (
          <div className="prompt-listen">
            <button className="listen-orb" onClick={() => play(atlas.audio(entry, settings.accent), entry.w, settings.accent)} aria-label="再听一遍">
              <Volume2 size={40} strokeWidth={1.6} />
              <span />
            </button>
            <button className="link" onClick={() => play(atlas.audio(entry, settings.accent), entry.w, settings.accent, 0.7)}>
              慢速播放
            </button>
          </div>
        )}
        {step.kind === "spell" && <SpellPrompt entry={entry} refw={ref} hints={hints} />}
      </section>

      {/* The answer zone keeps a steady footprint: on a phone the verdict takes
          the options' exact slot instead of being added under them, so the four
          choices, then the verdict, always occupy the same band at the bottom
          and the prompt above never has to move. */}
      <div className={`answer-zone ${step.kind === "spell" ? "" : "has-options"} ${pending ? "is-answered" : ""}`}>
        {step.kind === "spell" ? (
          <SpellInput entry={entry} pending={pending} hints={hints} onHint={() => setHints((h) => Math.min(entry.w.length - 1, h + 1))} onSubmit={(v) => submit(v, accepts(v, entry.w))} />
        ) : (
          <ul className={`options ${step.kind === "meaning" ? "options-zh" : "options-en"}`}>
            {options.map((o) => {
              const isAnswer = o.id === ref.id;
              const chosen = pending?.value === o.id;
              const cls = pending ? (isAnswer ? "is-answer" : chosen ? "is-chosen" : "is-dim") : "";
              return (
                <li key={o.id}>
                  {/* No 1–4 badge: on a phone the keys are never pressed, and the
                      digits only competed with the answers. */}
                  <button className={`option ${cls}`} data-option={o.id} onClick={() => submit(o.id, isAnswer)} disabled={!!pending}>
                    <span lang={step.kind === "meaning" ? "zh" : "en"}>{step.kind === "meaning" ? o.zh : o.word}</span>
                    {pending && isAnswer && <Check size={20} className="option-mark" />}
                    {pending && chosen && !isAnswer && <X size={20} className="option-mark" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {pending && <Feedback entry={entry} refw={ref} correct={pending.correct} onNext={next} />}
      </div>
    </div>
  );
}

function SpellPrompt({ entry, refw, hints }: { entry: Entry; refw: WordRef; hints: number }) {
  const atlas = useAtlas();
  const accent = useStore((s) => s.settings.accent);
  const sentence = entry.ex[0] ? gap(entry.ex[0].en, entry.w) : null;
  void hints;
  return (
    <div className="prompt-spell">
      <Illustration src={atlas.img(entry)} word={entry.w} topic={refw.topic} eager className="spell-art" />
      <div>
        <p className="spell-zh">
          <span className="pos">{entry.senses[0].pos}</span> {entry.senses[0].zh}
        </p>
        {sentence && (
          <p className="cloze cloze-sm" lang="en">
            <LookupText text={sentence.before} />
            <span className="blank">　　　</span>
            <LookupText text={sentence.after} />
          </p>
        )}
        <Speak url={atlas.audio(entry, accent)} text={entry.w} accent={accent} size="sm" label="播放发音" keepFocus refocus={() => restoreField(document.querySelector<HTMLInputElement>(".spell-input"))} />
      </div>
    </div>
  );
}

function SpellInput({ entry, pending, hints, inputRef, onHint, onSubmit }: { entry: Entry; pending?: { correct: boolean; value: string }; hints: number; inputRef?: React.RefObject<HTMLInputElement | null>; onHint: () => void; onSubmit: (v: string) => void }) {
  const [value, setValue] = useState("");
  const fallbackRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? fallbackRef;
  const target = entry.w;
  const maxTarget = useMemo(
    () => spellingsOf(normalize(target)).reduce((longest, alt) => (Array.from(alt).length > Array.from(longest).length ? alt : longest), target),
    [target],
  );
  const prefix = target.slice(0, hints);
  useEffect(() => {
    if (hints && !normalize(value).startsWith(normalize(prefix))) setValue(prefix);
    focusField(input.current);
    revealField(input.current);
  }, [hints]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = pending ? pending.value : value;
  const shownChars = Array.from(shown);
  const targetChars = Array.from(target);
  const slotCount = pending?.correct ? Math.max(1, shownChars.length) : Math.max(targetChars.length, shownChars.length);
  return (
    <form
      className="spell"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending && value.trim()) onSubmit(value);
      }}
    >
      {pending && !pending.correct ? (
        <SpellDiff typed={pending.value} expected={target} />
      ) : (
        <div className="slots" aria-hidden="true" onClick={() => input.current?.focus()}>
          {Array.from({ length: slotCount }, (_, i) => {
            const ch = pending?.correct ? shownChars[i] : targetChars[i] ?? shownChars[i] ?? "";
            const typed = shownChars[i];
            return (
              <span
                key={i}
                className={`slot ${ch === " " ? "slot-space" : ""} ${typed !== undefined ? (pending ? "is-ok" : "is-filled") : ""} ${!pending && i === shownChars.length ? "is-caret" : ""}`}
              >
                {typed ?? ""}
              </span>
            );
          })}
        </div>
      )}
      <input
        ref={input}
        className="spell-input"
        value={shown}
        onChange={(e) => {
          if (pending) return;
          const next = clampSpellInput(e.target.value, maxTarget);
          // Same cadence as the Practice typing page: one key cue per newly
          // typed character, plus a throttled haptic. IME input generates no
          // pointer events, so the global tap listener cannot cover this.
          if (typingDelta(value, next, target).total > 0) typingFeedback();
          setValue(next);
        }}
        autoFocus
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        aria-label={`输入拼写，共 ${target.length} 个字符`}
        readOnly={!!pending}
      />
      {!pending && (
        <div className="spell-actions">
          <button type="button" className="btn btn-ghost" onClick={onHint} disabled={hints >= target.length - 1}>
            <Lightbulb size={17} /> 显示字母提示
          </button>
          <button type="submit" className="btn btn-primary" disabled={!value.trim()}>
            检查答案 <kbd>Enter</kbd>
          </button>
        </div>
      )}
    </form>
  );
}

/**
 * The verdict card. It carries the word, its recording, the example with its
 * own recording, and a way into the full entry — so a miss can be repaired on
 * the spot instead of waiting for the next meeting.
 */
function Feedback({ entry, refw, correct, onNext }: { entry: Entry; refw: WordRef; correct: boolean; onNext: () => void }) {
  const atlas = useAtlas();
  const accent = useStore((s) => s.settings.accent);
  const dailyRate = useStore((s) => s.settings.exRateDaily);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [tight, setTight] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    // Only the phone layout puts the verdict in the answers' slot; on a wide
    // screen it is simply added under them and has room of its own.
    if (!window.matchMedia("(max-width: 759px)").matches) return;
    const row = el?.parentElement?.querySelector<HTMLElement>(".options");
    if (!el || !row) return;
    // The card lives in the band the four answers left. When the scene is
    // scaled up, or the screen is narrower than the CSS was written for, the
    // card can still come out taller than that band — and then the prompt above
    // would have to give up height, which is the jump this whole exercise is
    // about. The example is the block to drop: it is the longest, and on a
    // picture question it is printed above the answers already.
    if (el.getBoundingClientRect().height > row.getBoundingClientRect().height + 1) setTight(true);
  }, []);
  useEffect(() => {
    btn.current?.focus({ preventScroll: true });
    // The card is drawn in the slot the four options just had, so it is already
    // in view and nothing below it has to move. Only a card that outgrows that
    // slot — a very large text scale on a very short screen — gets a nudge,
    // and only far enough to show the button.
    const el = box.current;
    if (!el) return;
    const visible = window.visualViewport?.height ?? window.innerHeight;
    if (el.getBoundingClientRect().bottom > visible - 4) el.scrollIntoView({ block: "end", behavior: "smooth" });
  }, []);
  const ex = entry.ex[0];
  return (
    <div ref={box} className={`feedback ${correct ? "is-right" : "is-wrong"} ${tight ? "is-tight" : ""}`} role="status">
      <div className="feedback-inner">
        <Illustration src={atlas.img(entry, "thumb")} word={entry.w} topic={refw.topic} className="feedback-art" />
        <div className="feedback-text">
          <p className="feedback-verdict">{correct ? "答对了" : "这次没答对，看看词义再试"}</p>
          {/* The word and its two recordings belong together: on a phone they
              share a row when they fit, which is the line that keeps the card
              inside the band the four options had. */}
          <div className="feedback-head">
            <button type="button" className="feedback-word" onClick={() => openWord(entry.id)} aria-label={`查看 ${entry.w} 的词卡`}>
              <b lang="en">{entry.w}</b>
              <span className="ipa">{entry.uk || entry.us}</span>
              <ArrowUpRight size={15} strokeWidth={2.2} className="feedback-go" aria-hidden="true" />
            </button>
            <div className="feedback-tools">
              <Speak url={atlas.audio(refw, accent)} text={entry.w} accent={accent} size="sm" label="播放发音" />
              {ex && <Speak url={atlas.audio(entry, "ex")} text={ex.en} accent={accent} rate={dailyRate} size="sm" label="播放例句" />}
            </div>
          </div>
          <p className="feedback-zh">
            {entry.senses
              .slice(0, 2)
              .map((s) => `${s.pos} ${s.zh}`)
              .join("　")}
          </p>
          {ex && (
            <div className="feedback-sentence">
              <p className="feedback-ex" lang="en">
                <Highlight text={ex.en} word={entry.w} />
              </p>
              <p className="feedback-zh">{ex.zh}</p>
            </div>
          )}
        </div>
        <button ref={btn} className={`btn btn-xl ${correct ? "btn-sage" : "btn-terra"}`} onClick={onNext}>
          继续 <ArrowRight size={20} />
        </button>
      </div>
    </div>
  );
}

function Summary({ session }: { session: ActiveSession }) {
  const atlas = useAtlas();
  useEffect(() => {
    if (store.get().settings.sfx) void cue("complete");
  }, []);
  const stats = sessionStats(session);
  const words = [...new Set(session.steps.map((s) => s.id))].map((id) => atlas.byId.get(id)!).filter(Boolean);
  const wrong = words.filter((w) => session.graded[w.id] === Rating.Again);
  const minutes = Math.max(1, Math.round(((session.finished ?? Date.now()) - session.started) / 60000));
  const done = () => {
    store.progress((p) => ({ ...p, session: null }));
    go({ page: "today" });
  };
  const again = () => {
    const { progress, settings } = store.get();
    store.progress((p) => ({ ...p, session: buildSession(atlas, progress, settings, { ids: wrong.map((w) => w.id) }) }));
  };
  return (
    <div className="learn summary">
      <div className="summary-card">
        <div className="summary-sky">
          <Galaxy mode="mini" highlight={words.map((w) => w.id)} ignite />
          <p>本轮学练 {words.length} 个词</p>
        </div>
        <p className="eyebrow">学习记录</p>
        <h1 className="display">本轮完成</h1>
        <div className="summary-stats">
          <Ring value={stats.accuracy / 100} size={128} tone={stats.accuracy >= 60 ? "sage" : "terra"}>
            <b>{stats.accuracy}%</b>
            <small>首次正确率</small>
          </Ring>
          <dl>
            <div>
              <dt>新词</dt>
              <dd>{session.newIds.length}</dd>
            </div>
            <div>
              <dt>复习</dt>
              <dd>{session.reviewIds.length}</dd>
            </div>
            <div>
              <dt>用时</dt>
              <dd>
                {minutes}
                <small>分钟</small>
              </dd>
            </div>
          </dl>
        </div>
        <ul className="summary-words">
          {words.map((w) => (
            <li key={w.id} className={session.graded[w.id] === Rating.Again ? "is-wrong" : ""}>
              <Illustration src={atlas.img(w, "thumb")} word={w.word} topic={w.topic} />
              <span lang="en">{w.word}</span>
              <small>{w.zh}</small>
            </li>
          ))}
        </ul>
        <p className="summary-note">已根据作答情况安排下次复习。答错的词会更早复习。</p>
        <div className="summary-actions">
          {wrong.length > 0 && (
            <button className="btn btn-ghost" onClick={again}>
              <RotateCcw size={18} /> 再练 {wrong.length} 个错词
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => shareSession(atlas, session)}>
            <Share2 size={18} /> 分享学习卡
          </button>
          <button className="btn btn-primary btn-xl" onClick={done} ref={(b) => b?.focus({ preventScroll: true })}>
            返回今日 <ArrowRight size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Page-level shortcuts that ignore typing in inputs (except Enter, which forms handle). */
export function useKeys(map: Record<string, () => void>) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      // A word card opened over the session owns the keyboard: Space would
      // otherwise answer or advance the question behind it.
      if (currentLocation().word) return;
      const t = e.target as HTMLElement;
      const typing = t.tagName === "INPUT" || t.tagName === "TEXTAREA";
      if (typing && !(e.key === "Enter" && (t as HTMLInputElement).readOnly)) return;
      if (t.tagName === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
      const fn = ref.current[e.key];
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}
