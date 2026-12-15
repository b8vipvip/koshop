<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/auth.php';

function checkAuth(bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

$missing = koshopChatApiAuthError(false, 'Bearer secret');
checkAuth($missing !== null && $missing['status'] === 503, 'Missing server token must fail closed with 503.');

$blank = koshopChatApiAuthError('   ', 'Bearer secret');
checkAuth($blank !== null && $blank['status'] === 503, 'Blank server token must fail closed with 503.');

$missingHeader = koshopChatApiAuthError('secret', '');
checkAuth($missingHeader !== null && $missingHeader['status'] === 401, 'Missing Authorization must return 401.');

$wrongToken = koshopChatApiAuthError('secret', 'Bearer wrong');
checkAuth($wrongToken !== null && $wrongToken['status'] === 401, 'Wrong token must return 401.');

$validToken = koshopChatApiAuthError('secret', 'Bearer secret');
checkAuth($validToken === null, 'Exact Bearer token must be accepted.');

echo "PASS chat API auth: missing/blank fail closed; missing/wrong token rejected; valid token accepted.\n";
