# MUNYAR TELEGRAM

واجهة مراسلة مستقلة بهوية MUNYAR، مبنية كتطبيق ويب عربي RTL ومتجاوب، وتتصل بمنصة Telegram عبر خادم Node.js.

## البنية الحالية

- `apps/web`: React + TypeScript + Vite، مع Lucide للأيقونات وهوية MUNYAR الأصلية.
- `apps/server`: Fastify + TypeScript، وطبقة اتصال Telegram.
- `telegram`: محرك GramJS ما زال المحرك النشط في الإنتاج إلى أن ينجح ترحيل TDLib واختباره.
- `tdl` و`prebuilt-tdlib`: تجهيز مكتبات TDLib الرسمية في بيئة الخادم لمرحلة بناء المحرك الجديد؛ لم يتم تفعيل المحرك بعد.
- `render.yaml`: إعداد خدمة Render وقاعدة البيانات.

## التشغيل المحلي

1. ثبّت Node.js 20 أو أحدث.
2. انسخ `.env.example` إلى `.env` وأدخل أسرار Telegram API في الخادم فقط.
3. نفّذ `npm install`.
4. نفّذ `npm run dev`.
5. افتح `http://localhost:5173`.

## متغيرات البيئة

- `TELEGRAM_API_ID`: رقم API ID.
- `TELEGRAM_API_HASH`: سر API Hash؛ لا تضعه في الواجهة أو Git.
- `WEB_ORIGIN`: أصل الواجهة المسموح به عبر CORS.
- `SESSION_TTL_MINUTES`: مدة انتهاء الجلسات المؤقتة.
- `DATABASE_URL` و`SESSION_ENCRYPTION_KEY`: مطلوبان لتخزين الجلسات مشفرة واستعادتها بعد إعادة تشغيل الخادم.

## استراتيجية دعم Telegram

TDLib هي محرك العميل المستهدف، بينما Bot API تكامل منفصل للبوتات وMini Apps. لا تُحمّل مكتبات TDLib الأصلية في المتصفح. راجع `docs/TELEGRAM-FEATURE-COVERAGE.md` لمصفوفة الخصائص وبوابات الاختبار.

## الأمان

- لا تحفظ API Hash أو كلمات مرور الحساب أو رموز التحقق في المستودع.
- جلسات المستخدم يجب أن تبقى مشفرة ومحمية، مع إمكانية إبطالها.
- لا تُعلن اكتمال أي ميزة قبل اختبارها فعليًا مع حساب تجريبي.
- لا تستخدم هذا المشروع للإيحاء بأنه تطبيق رسمي تابع لشركة Telegram.

## البناء

`npm run build`
