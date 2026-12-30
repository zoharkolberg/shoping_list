# הרצת בדיקות OAuth, CSP, Google Sheets והאפליקציה המקומית


## פיילוט משפחתי — שער F1 (משימה #49)

מימוש מבודד תחת `poc/firestore/`; אינו חלק מה-PWA הפעילה. בדיקת קישורים ללא תלות חיצונית:
```sh
node --test poc/firestore/invitation.test.mjs
```
בדיקת Rules דורשת Node, Java 21 ו-Firebase CLI 15.0.0 (גרסה 16.0.1 דורשת Java 25). להעתיק את poc/firestore ואת poc/app לתיקיות אחיות בשם firestore ו-app בסביבה זמנית ולעבור לתיקיית firestore, להתקין בה כלי פיתוח בלבד ולהריץ:
```sh
npm install --no-save fake-indexeddb@6.2.4 firebase-tools@15.0.0 @firebase/rules-unit-testing@6.0.0 firebase@13.5.1
mkdir -p tmp emulator-cache
TMPDIR="$PWD/tmp" FIREBASE_EMULATORS_PATH="$PWD/emulator-cache" npx firebase emulators:exec --only firestore --project demo-shopping-family "node --test rules.test.mjs"
```
ההרצה משתמשת בפרויקט הדמה בלבד, לא בפרויקט בענן. אין לבצע deploy או להחליף את הכללים בענן. 30.12.2026: 3 בדיקות יחידה עברו; תרחיש Rules הכולל 25 קביעות עבר ב-Firestore Emulator 1.20.2. בדיקות F1 אינן מכסות סנכרון, אפליקציה אמיתית, טוקנים חיים או מכשיר פיזי. בדיקות רשימות נדרשות בשער F2; בגרסת F1 הכללים חסמו נתונים גם לחבר שהצטרף.

הבדיקות משתמשות ב־Node.js, ב־Playwright וב־Chromium ככלי פיתוח. הדפדפן מריץ את עמוד ה־POC דרך HTTP מקומי תחת `/shoping_list/`. הבדיקות מדמות את GIS, את UserInfo, Drive ו־Sheets עם מזהי דמה וכתובות תחת `example.test`. אין צורך בחשבון Google או ב־OAuth Client ID אמיתי.

## Codex

נבדק עם Node.js 24.22.3, Playwright 1.62.1, Chromium 156 ו־Python 3. פתחו שני טרמינלים בשורש המאגר. בטרמינל הראשון הריצו:

```sh
TEST_WEB_ROOT="$(mktemp -d)"
ln -s "$PWD" "$TEST_WEB_ROOT/shoping_list"
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$TEST_WEB_ROOT"
```

בטרמינל השני הריצו:

```sh
node --check poc/app.js
node --check poc/sheets.js
node --check poc/sheets-ui.js
node --check tests/oauth.test.cjs
node --check tests/sheets.test.cjs
NODE_PATH="$(dirname "$(dirname "$(command -v node)")")/node_modules" \
  POC_CHROMIUM="$(command -v chromium)" \
  node --test tests/*.test.cjs
git diff --check
```

הפקודה מניחה ש־Playwright מותקן לצד Node.js של Codex וש־`chromium` נמצא ב־`PATH`. אם Playwright או Chromium חסרים, אפשר להשתמש ב־Node.js 24 וב־npm ולהתקין את כלי הבדיקה בתיקייה זמנית. השאירו את שרת ה־HTTP פעיל:

```sh
TEST_TOOLS="$(mktemp -d)"
npm install --prefix "$TEST_TOOLS" --no-audit --no-fund playwright@1.62.1
PLAYWRIGHT_BROWSERS_PATH="$TEST_TOOLS/browsers" \
  "$TEST_TOOLS/node_modules/.bin/playwright" install chromium
NODE_PATH="$TEST_TOOLS/node_modules" PLAYWRIGHT_BROWSERS_PATH="$TEST_TOOLS/browsers" \
  node --test tests/*.test.cjs
```

ל־Chromium דרושות גם ספריות המערכת של הדפדפן. לאחר הבדיקות אפשר לעצור את השרת עם Ctrl+C.

## גבולות האימות

תוצאות הסוויטה הן תוצאות סימולציה. תרחישי הזמן משתמשים בשעון של Playwright. עבור שימוש חי עם חשבונות הבדיקה ועם Pages, ראו את [הוראות ההרצה הידנית](../poc/README.md). אימות TLS בדפדפן נשאר פעיל.

הבדיקה הסטטית משווה את מדיניות ה־CSP להנחיות GIS עבור `script-src`, `style-src`, `frame-src` ו־`connect-src`. בדיקת Chromium מאמתת שתגית `<style>` שנוספה בזמן ריצה קובעת את גובהו של iframe מדומה, ושמאפיין `style` וסקריפט inline נחסמים. בדיקת Picker מדמה בחירת גיליון משותף וגילוי מחדש אחרי חיבור חוזר. ל־`connect-src` נוספים מקורות ה־API הדרושים ל־UserInfo, Drive ו־Sheets. `default-src 'none'` נשאר ברירת המחדל. [הנחיות Google ל־CSP](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid#content_security_policy)


`tests/local-pwa.test.cjs` מריץ את האפליקציה המקומית ב־Chromium עם IndexedDB ו־Service Worker אמיתיים ובנתוני דמה. הבדיקות מכסות יצירה ופתיחה מחדש, פריסה ב־320 וב־390 פיקסלים, עריכה וסימון, בחירה בכפילויות, פעולות מקבילות, כשל עסקה והתאוששות, תחום המטמון ופתיחה ללא רשת אחרי הכנה. בדיקת עדכון המעטפת מגישה גרסה חסרה וגרסה שלמה משרת בדיקה מקומי. מצב ללא רשת מדומה ב־Playwright. בדיקת התקנה במכשירים פיזיים מתבצעת בנפרד. [הוראות בדיקת מכשיר](../poc/README.md#בדיקה-במכשירים-אמיתיים)

### F2 — 30.12.2026
אותן פקודות עם התלויות לעיל. שלושת תרחישי האמולטור רצים לפי הסדר עם מצב משותף. הם מכסים הזמנות וחברות, שני לקוחות עם שינוי מקביל וניסיון חוזר, ובדיקת תור שנוצר באמצעות db.js עם IndexedDB מדומה. פתיחה מחדש באותו תהליך אינה בדיקת הפסקת תהליך או מכשיר. אין לפרוס כללים במסגרת הבדיקה.
