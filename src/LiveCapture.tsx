// كاميرا حية جوه التطبيق: تصوير مباشر بس، مفيش اختيار من المعرض.
// وضع liveness (السيلفي): بيطلب يبص يمين وشمال قبل ما يلقط عشان يتأكد إن قدامه شخص حقيقي.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadFaceModels, readLiveFace, faceTurnRatio } from './verify';
import { HeadTurnTracker } from './turn';

// نسخة الاختبار الداخلية (SHOT) بس اللي فيها زرار التقاط يدوي مع وضع الـ liveness، عشان نقدر نختبر الفلو آليا.
const SHOT = import.meta.env.VITE_SHOT === '1';

export function LiveCapture({ title, hint, facing, liveness, maxW, onDone, onClose }: {
    title: string; hint: string; facing: 'user' | 'environment'; liveness?: boolean; maxW: number;
    onDone: (dataUrl: string) => void; onClose: () => void;
}) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const aliveRef = useRef(true);
    const [phase, setPhase] = useState<'start' | 'live' | 'shot'>('start');
    const [note, setNote] = useState('ثانية واحدة...');
    const [err, setErr] = useState('');
    const [shotUrl, setShotUrl] = useState('');
    const [allowManual, setAllowManual] = useState(false);

    useEffect(() => {
        aliveRef.current = true;
        (async () => {
            try {
                if (liveness) { setNote('بنجهز فحص الأمان...'); await loadFaceModels(); }
                if (!aliveRef.current) return;
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false,
                });
                if (!aliveRef.current) { stream.getTracks().forEach(t => t.stop()); return; }
                streamRef.current = stream;
                if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => {}); }
                setPhase('live');
                setNote(liveness ? 'قرّب وشك من الدايرة' : hint);
            } catch {
                if (aliveRef.current) setErr('مش قادرين نوصل للكاميرا. من إعدادات التطبيق اسمح بالكاميرا وجرب تاني.');
            }
        })();
        return () => { aliveRef.current = false; streamRef.current?.getTracks().forEach(t => t.stop()); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // فحص لف الوش: عتبات متكيفة على الوش قدام الكاميرا (HeadTurnTracker)، وفريم واحد بس في كل لحظة
    // (من غير الـ busy guard الكشف كان بيتراكم على الموبايلات المتوسطة والفريمات كانت بتوصل مبهدلة).
    useEffect(() => {
        if (phase !== 'live' || !liveness) return;
        const tracker = new HeadTurnTracker();
        let busy = false, done = false, manualShown = false;
        const iv = window.setInterval(async () => {
            const v = videoRef.current;
            if (!v || done || busy || v.readyState < 2) return;
            busy = true;
            try {
                const det = await readLiveFace(v);
                if (done) return;
                const st = tracker.feed(det ? faceTurnRatio(det.landmarks) : null);
                setNote(st.note);
                if (st.done) { done = true; window.setTimeout(capture, 300); }
            } finally { busy = false; }
        }, 140);
        // بعد 12 ثانية من غير تأكيد: زرار التقاط يدوي (برضه من الكاميرا الحية نفسها) بدل ما يتعلق
        const manualTo = window.setTimeout(() => { manualShown = true; setAllowManual(true); }, 12000);
        // لو زرار الالتقاط اليدوي ظهر، مفيش مهلة خطأ - الزرار نفسه هو مخرجه
        const to = window.setTimeout(() => { if (!done && !manualShown) { done = true; setErr('محتاجين نشوفك بتبص يمين وشمال عشان نتأكد إنك شخص حقيقي. جرب تاني في نور أوضح وقرب وشك من الدايرة.'); } }, 45000);
        return () => { window.clearInterval(iv); window.clearTimeout(to); window.clearTimeout(manualTo); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phase, liveness]);

    const capture = () => {
        const v = videoRef.current; if (!v || !v.videoWidth) return;
        const scale = Math.min(1, maxW / v.videoWidth);
        const c = document.createElement('canvas');
        c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
        const ctx = c.getContext('2d'); if (!ctx) return;
        if (facing === 'user') { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
        ctx.drawImage(v, 0, 0, c.width, c.height);
        setShotUrl(c.toDataURL('image/jpeg', 0.90));
        setPhase('shot');
    };

    const back = () => { setShotUrl(''); setPhase('live'); setNote(liveness ? 'قرّب وشك من الدايرة' : hint); };

    // بورتال على body مباشرة: من غيره الدايالوج بيتقيد بسياق التكديس (z-index) بتاع الصفحة اللي وراه
    // وشريط الأزرار الثابت تحت (z-index 40) كان بيغطي زرار الالتقاط على الموبايلات الصغيرة.
    return createPortal(<div style={{ position: 'fixed', inset: 0, zIndex: 90, background: '#0B0920', display: 'flex', flexDirection: 'column', direction: 'rtl' }} role="dialog" aria-modal="true" aria-label={title}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 'calc(env(safe-area-inset-top, 0px) + 14px) 18px 10px', color: '#fff' }}>
            <button type="button" onClick={onClose} aria-label="إلغاء التصوير" style={{ width: 38, height: 38, borderRadius: 12, background: 'rgba(255,255,255,.1)', border: 0, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
            <b style={{ fontSize: 16 }}>{title}</b>
        </div>
        <div style={{ flex: 1, position: 'relative', overflow: 'hidden', margin: '0 18px', borderRadius: 24, background: '#000' }}>
            {phase !== 'shot'
                ? <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover', transform: facing === 'user' ? 'scaleX(-1)' : 'none' }} />
                : <img src={shotUrl} alt="الصورة الملتقطة" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
            {phase === 'live' && liveness && <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                <div style={{ width: '62%', aspectRatio: '3/4', border: '3px dashed rgba(255,255,255,.75)', borderRadius: '50%' }} />
            </div>}
        </div>
        <div style={{ padding: '14px 22px calc(env(safe-area-inset-bottom, 0px) + 22px)', textAlign: 'center' }}>
            {err
                ? <>
                    <div style={{ color: '#ffb3c7', fontSize: 13.5, fontWeight: 600, marginBottom: 12 }}>{err}</div>
                    <button type="button" onClick={onClose} style={{ background: 'none', border: 0, color: '#fff', fontFamily: 'inherit', fontSize: 14, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>ارجع</button>
                </>
                : phase === 'shot'
                    ? <div style={{ display: 'flex', gap: 12 }}>
                        <button type="button" onClick={back} style={{ flex: 1, padding: 14, borderRadius: 16, border: '2px solid rgba(255,255,255,.25)', background: 'none', color: '#fff', fontFamily: 'inherit', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>أعد التصوير</button>
                        <button type="button" onClick={() => onDone(shotUrl)} style={{ flex: 2, padding: 14, borderRadius: 16, border: 0, background: 'linear-gradient(135deg,#5B2A86,#C724B1)', color: '#fff', fontFamily: 'inherit', fontSize: 14, fontWeight: 800, cursor: 'pointer' }}>استخدم الصورة</button>
                    </div>
                    : <>
                        <div style={{ color: '#cfc9ee', fontSize: 13.5, fontWeight: 600, minHeight: 20 }}>{note}</div>
                        {!liveness && <button type="button" onClick={capture} aria-label="التقط الصورة" style={{ marginTop: 10, width: 68, height: 68, borderRadius: '50%', border: '4px solid #fff', background: 'rgba(255,255,255,.25)', cursor: 'pointer' }} />}
                        {liveness && SHOT && !allowManual && <button type="button" onClick={capture} aria-label="التقط الصورة (اختبار)" style={{ marginTop: 10, width: 68, height: 68, borderRadius: '50%', border: '4px solid #fff', background: 'rgba(255,255,255,.25)', cursor: 'pointer' }} />}
                        {liveness && allowManual && <button type="button" onClick={capture} style={{ marginTop: 10, padding: '12px 22px', borderRadius: 14, border: '2px solid rgba(255,255,255,.3)', background: 'rgba(255,255,255,.08)', color: '#fff', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 700, cursor: 'pointer' }}>الحركة مش بتتقري؟ التقط يدوي من هنا</button>}
                        {liveness && <div style={{ marginTop: 10, fontSize: 11.5, color: '#8f88b8' }}>الصورة بتتلقط لوحدها بعد ما تبص يمين وشمال · الفحص بيتم على موبايلك، مفيش فيديو بيتحفظ</div>}
                    </>}
        </div>
    </div>, document.body);
}
