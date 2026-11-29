// منطق كشف لف الوش (liveness) كوحدة نقية من غير face-api عشان تتختبر لوحدها.
// الفكرة: بنقيس نسبة مكان طرف الأنف بين ناحيتي الفك (0 = ناحية، 1 = الناحية التانية، ~0.5 = قدام).
// الكاميرا الأمامية الخام بتكون معكوسة: لو بصيت يمين، الأنف بيتحرك ناحية شمال الصورة، فالنسبة بتقل.
// العتبة نسبية من خط أساس بيتقاس وأنت باصص قدام، عشان تشتغل على أي وش وأي كاميرا.

export type TurnStage = 'calibrate' | 'right' | 'left' | 'done';
export type TurnState = { note: string; done: boolean; stage: TurnStage };

const SHIFT = 0.10;   // إزاحة الأنف المطلوبة كنسبة من عرض الوش (متسامحة بس فوق التشويش)
const HITS = 2;       // فريمين متتاليين للتأكيد (يفلتر اهتزاز الكشف)
const CAL_SAMPLES = 6; // عينات خط الأساس وأنت باصص قدام

export class HeadTurnTracker {
    private samples: number[] = [];
    private baseline: number | null = null;
    private stage: TurnStage = 'calibrate';
    private hits = 0;
    private flipKnown = false; // بعض الكاميرات بتوصل الفريمات معكوسة - بنكتشفها من أول حركة ونكيف
    private flip = false;

    // ratio من faceTurnRatio، أو null لو الوجه مش مقروء في الفريم ده
    feed(ratio: number | null): TurnState {
        if (this.stage === 'done') return { note: 'تمام! بنلقط الصورة...', done: true, stage: 'done' };
        if (ratio === null || !isFinite(ratio)) {
            const note = this.stage === 'right' ? 'بص يمين براحة 👉'
                : this.stage === 'left' ? 'بص شمال براحة 👈'
                : 'قرّب وشك من الدايرة وخلي النور كويس';
            return { note, done: false, stage: this.stage };
        }
        if (this.stage === 'calibrate') {
            this.samples.push(ratio);
            if (this.samples.length < CAL_SAMPLES) {
                return { note: 'ثبّت وشك قدام الدايرة...', done: false, stage: 'calibrate' };
            }
            const sorted = [...this.samples].sort((a, b) => a - b);
            this.baseline = sorted[Math.floor(sorted.length / 2)];
            this.stage = 'right';
            return { note: 'بص يمين براحة 👉', done: false, stage: 'right' };
        }
        const base = this.baseline!;
        const movedRight = ratio <= base - SHIFT; // المتوقع من "بص يمين" في الصورة الخام
        const movedLeft = ratio >= base + SHIFT;
        if (this.stage === 'right') {
            // أول حركة كبيرة بتحدد لو الكاميرا معكوسة؛ المهم إنه بص ناحية واحدة بوضوح
            if (!this.flipKnown) {
                if (movedRight || movedLeft) { this.flipKnown = true; this.flip = movedLeft; this.hits = 1; }
            } else {
                const ok = this.flip ? movedLeft : movedRight;
                this.hits = ok ? this.hits + 1 : 0;
            }
            if (this.hits >= HITS) {
                this.stage = 'left'; this.hits = 0;
                return { note: 'تمام! دلوقتي بص شمال 👈', done: false, stage: 'left' };
            }
            return { note: 'بص يمين براحة 👉', done: false, stage: 'right' };
        }
        // stage === 'left': العكس بالظبط من اللي اتحسب يمين
        const ok = this.flip ? movedRight : movedLeft;
        this.hits = ok ? this.hits + 1 : 0;
        if (this.hits >= HITS) {
            this.stage = 'done';
            return { note: 'تمام! بنلقط الصورة...', done: true, stage: 'done' };
        }
        return { note: 'بص شمال براحة 👈', done: false, stage: 'left' };
    }
}
