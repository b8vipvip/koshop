<?php
$koshopLhcRoot = rtrim((string)($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
if ($koshopLhcRoot === '') { $koshopLhcRoot = rtrim((string)(getenv('KOSHOP_LHC_ROOT') ?: dirname(__DIR__, 2)), '/'); }
$koshopModuleDir = $koshopLhcRoot . '/modules/lhkoshopchat';
require_once $koshopModuleDir . '/dashboard-access.php';

$tpl = erLhcoreClassTemplate::getInstance('lhkoshopchat/dashboard.tpl.php');

$visible = array();
$selected = false;
$errors = array();

try {
    $statuses = array();

    foreach (array('STATUS_PENDING_CHAT', 'STATUS_ACTIVE_CHAT', 'STATUS_CLOSED_CHAT') as $const) {
        $full = 'erLhcoreClassModelChat::' . $const;
        if (defined($full)) {
            $statuses[] = constant($full);
        }
    }

    $params = array(
        'sort' => 'id DESC',
        'limit' => 80,
    );

    if (!empty($statuses)) {
        $params['filterin'] = array('status' => $statuses);
    }

    $items = erLhcoreClassModelChat::getList($params);
    if (!is_array($items)) throw new RuntimeException('Invalid dashboard query result');

    foreach ($items as $item) {
        $allow = koshopCanReadDashboardChat($item);

        if ($allow) {
            $visible[] = $item;
        }
    }

    $cid = isset($Params['user_parameters_unordered']['cid'])
        ? (int)$Params['user_parameters_unordered']['cid']
        : 0;

    foreach ($visible as $item) {
        if ((int)$item->id === $cid) {
            $selected = $item;
            break;
        }
    }

    if ($selected === false && count($visible) > 0) {
        $selected = $visible[0];
    }
} catch (Throwable $e) {
    // A dashboard failure is not a successful partial authorized snapshot.
    // Native storage exceptions may contain SQL values or private fields.
    $visible = array();
    $selected = false;
    error_log('[koshopchat] dashboard loading failed');
    $errors[] = '客服工作台暂不可用，请稍后重试。';
}

$tpl->set('chats', $visible);
$tpl->set('selected_chat', $selected);
$tpl->set('koshop_errors', $errors);

$Result['content'] = $tpl->fetch();
$Result['path'] = array(
    array('title' => 'Koshop 客服工作台')
);
