# MUNYAR TELEGRAM

واجهة مراسلة بهوية مستقلة، مبنية كتطبيق ويب متجاوب مع خادم Node.js يتصل بـ Telegram عبر MTProto باستخدام GramJS.

## البنية
- `apps/web`: React + TypeScript + Vite، تصميم عربي RTL ومهيأ للهاتف.
- `apps/server`: Fastify + TypeScript، حماية أساسية للـ API واتصال Telegram MTProto.
- `render.yaml`: إعداد Render Blueprint لخدمة ويب واحدة.

## التشغيل المحلي
1. ثبّت Node.js 20 أو أحدث.
2. انسخ `.env.example` إلى `.env` وأدخل متغيرات Telegram API في الخادم فقط.
3. نفّذ `npm install`.
4. نفّذ `npm run dev`.
5. افتح `http://localhost:5173`.

## متغيرات البيئة
- `TELEGRAM_API_ID`: رقم API ID.
- `TELEGRAM_API_HASH`: سر API Hash. لا تضعه في الواجهة أو Git.
- `WEB_ORIGIN`: أصل الواجهة المسموح به من CORS.
- `SESSION_TTL_MINUTES`: مدة انتهاء الجلسات المؤقتة.

## ملاحظات أمان وتشغيل مهمة
- جلسات MTProto ورموز الدخول محفوظة في ذاكرة الخادم فقط في هذا الإصدار؛ إعادة تشغيل الخادم تنهي جلسات المستخدمين. لا توجد قاعدة بيانات لتخزين الجلسات.
- لا تستخدم هذا الإصدار لخدمة عامة قبل إضافة تخزين جلسات مشفر، كوكيز آمنة HttpOnly، حماية CSRF، آلية تسجيل خروج/إبطال جلسات، اختبارات تكامل، ومراجعة أمنية.
- لا تُعد هذه النسخة بديلاً مكتملاً لكل خصائص Telegram؛ تحميل قائمة المحادثات وإرسال الرسائل أول مسار وظيفي، ويجب اختباره بحساب فعلي.
- أضف `TELEGRAM_API_ID` و`TELEGRAM_API_HASH` كـ Secrets في Render Dashboard بعد مراجعة خطة النشر. لا تضع الأسرار داخل ملفات المستودع.

## البناء
`npm run build`
