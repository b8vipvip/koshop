<?php

/**
 * Resolve an LHC operator supplied only by the trusted seller BFF.
 * The BFF maps the authenticated Dujiao username to this ID server-side.
 */
function koshopOperatorIdFromRequest($value = null) {
    if ($value === null) $value = $_SERVER['HTTP_X_KOSHOP_OPERATOR_ID'] ?? '';
    if (!is_string($value)&&!is_int($value))return 0;
    $value=(string)$value;
    if(preg_match('/^[1-9][0-9]{0,9}$/D',$value)!==1)return 0;
    $id = (int)$value;
    return $id > 0 ? $id : 0;
}

/** Reload department memberships without request/session cache when a
 * locked write or status result must use current authority. This mirrors
 * the native getUserDepartaments query and read-only minus writable rule.
 */
function koshopCurrentOperatorDepartments($operatorId){
    $stmt=ezcDbInstance::get()->prepare('SELECT dep_id, ro FROM lh_userdep WHERE user_id = ? ORDER BY id ASC');
    if(!$stmt||!$stmt->execute(array($operatorId)))throw new RuntimeException('Could not verify operator departments');
    $departments=array();$readOnly=array();$writable=array();
    $rows=$stmt->fetchAll(PDO::FETCH_ASSOC);
    // A failed fetch must never be interpreted as an empty read-only list.
    if(!is_array($rows)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000'))
        throw new RuntimeException('Could not fetch current operator departments');
    foreach($rows as $row){
        $dep=koshopOperatorNonNegativeId($row['dep_id']??null);
        $ro=koshopOperatorNonNegativeId($row['ro']??null);
        if($dep===null||!in_array($ro,array(0,1),true))throw new RuntimeException('Invalid department permission metadata');
        $departments[]=$dep;
        if($ro===1)$readOnly[]=$dep;else $writable[]=$dep;
    }
    return array($departments,array_values(array_diff($readOnly,$writable)));
}
function koshopOperatorNonNegativeId($value){
    if(is_int($value))return $value>=0?$value:null;
    if(!is_string($value)||preg_match('/^(0|[1-9][0-9]*)$/D',$value)!==1)return null;
    $max=(string)PHP_INT_MAX;
    if(strlen($value)>strlen($max)||(strlen($value)===strlen($max)&&strcmp($value,$max)>0))return null;
    return (int)$value;
}

class KoshopOperatorAuthorityUnavailable extends RuntimeException{}

/** Load current enabled operator. On strict mutation/status reconciliation
 * paths, a failed authority lookup is unavailable, not a definitive denial. */
function koshopLoadOperatorContext($operatorId,$refresh=false,$strict=false) {
    static $cache = array();
    $operatorId = (int)$operatorId;
    if ($operatorId <= 0) return null;
    if (!$refresh&&!$strict&&array_key_exists($operatorId, $cache)) return $cache[$operatorId];
    $unavailable=static function()use(&$cache,$operatorId,$strict){
        $cache[$operatorId]=null;
        error_log('[koshopchat] Failed to load mapped LHC operator permissions');
        if($strict)throw new KoshopOperatorAuthorityUnavailable('Current operator authority unavailable');
        return null;
    };

    try {
        if (!class_exists('erLhcoreClassModelUser') || !class_exists('erLhcoreClassUserDep')) return $unavailable();
        // Native fetch defaults to swallowing every Exception as false.
        // Strict checks bypass cached false and request exceptions.
        try{$user = erLhcoreClassModelUser::fetch($operatorId,!($refresh||$strict),$strict);}
        catch(ezcPersistentObjectNotFoundException $e){return $cache[$operatorId]=null;}
        if($user===null||$user===false)return $cache[$operatorId]=null;
        if(!is_object($user)||koshopOperatorNonNegativeId($user->id??null)!==$operatorId)return $unavailable();
        $disabled=koshopOperatorNonNegativeId($user->disabled??null);
        if($disabled===null)return $unavailable();
        if($disabled!==0)return $cache[$operatorId]=null;
        $allDepartments=koshopOperatorNonNegativeId($user->all_departments??null);
        if($allDepartments===null)return $unavailable();
        if (!method_exists($user, 'hasAccessTo')
            || !method_exists('erLhcoreClassUserDep', 'getUserDepartaments')
            || !method_exists('erLhcoreClassUserDep', 'getUserReadDepartments')) {
            return $unavailable();
        }
        if($refresh||$strict){
            [$departments,$readOnlyDepartments]=koshopCurrentOperatorDepartments($operatorId);
        }else{
            $cacheVersion = (int)($user->cache_version ?? 0);
            $departments = erLhcoreClassUserDep::getUserDepartaments($operatorId, $cacheVersion);
            $readOnlyDepartments = erLhcoreClassUserDep::getUserReadDepartments($operatorId, $cacheVersion);
        }
        if (!is_array($departments) || !is_array($readOnlyDepartments)) return $unavailable();
        $departmentIds=array_map('koshopOperatorNonNegativeId',$departments);
        $readOnlyIds=array_map('koshopOperatorNonNegativeId',$readOnlyDepartments);
        if(in_array(null,$departmentIds,true)||in_array(null,$readOnlyIds,true))return $unavailable();
        return $cache[$operatorId] = array(
            'id' => $operatorId,
            'user' => $user,
            'all_departments' => $allDepartments,
            'departments' => $departmentIds,
            'read_only_departments' => $readOnlyIds,
            'allow_open_closed' => (bool)$user->hasAccessTo('lhchat', 'allowopenclosedchats'),
            'allow_open_remote' => (bool)$user->hasAccessTo('lhchat', 'allowopenremotechat'),
        );
    } catch (KoshopOperatorAuthorityUnavailable $e) {
        throw $e;
    } catch (Throwable $e) {
        return $unavailable();
    }
}

/**
 * Mirrors Live Helper Chat hasAccessToRead() without relying on a PHP-FPM
 * browser session. All role and department data comes from the mapped LHC user.
 */
function koshopOperatorCanReadChat($chat, $operatorId,$refresh=false,$strict=false) {
    return koshopOperatorContextCanReadChat($chat, koshopLoadOperatorContext($operatorId,$refresh,$strict));
}

/** The canonical read decision depends only on owner, department and status. */
function koshopOperatorContextCanReadChat($chat, $operator) {
    if (!is_array($operator) || !is_object($chat)) return false;

    // Missing/malformed fields are not evidence of an unassigned chat.
    $chatOwner=koshopOperatorNonNegativeId($chat->user_id??null);
    $departmentId=koshopOperatorNonNegativeId($chat->dep_id??null);
    $status=koshopOperatorNonNegativeId($chat->status??null);
    if($chatOwner===null||$departmentId===null||$status===null)return false;
    $closedStatus = defined('erLhcoreClassModelChat::STATUS_CLOSED_CHAT')
        ? (int)constant('erLhcoreClassModelChat::STATUS_CLOSED_CHAT') : 2;
    $operatorChatStatus = defined('erLhcoreClassModelChat::STATUS_OPERATORS_CHAT')
        ? (int)constant('erLhcoreClassModelChat::STATUS_OPERATORS_CHAT') : 4;

    if ($operator['all_departments'] === 0 && $departmentId !== 0) {
        if (!$operator['allow_open_closed'] && $status === $closedStatus) return false;
        if ($chatOwner === $operator['id']) return true;
        if (!$operator['departments']) return false;
        if (in_array($departmentId, $operator['departments'], true)) {
            if ($operator['allow_open_remote'] || $status === $operatorChatStatus) return true;
            return $chatOwner === 0 || $chatOwner === $operator['id'];
        }
        return false;
    }

    if ($operator['all_departments'] !== 0 && $chatOwner !== 0
        && $chatOwner !== $operator['id'] && !$operator['allow_open_remote']) {
        return false;
    }
    if (!$operator['allow_open_closed'] && $status === $closedStatus) return false;
    return true;
}

/** LHC write permission: owner, or a department not marked read-only. */
function koshopOperatorCanWriteChat($chat, $operatorId,$refresh=false) {
    $operator=koshopLoadOperatorContext($operatorId,$refresh);
    if(!koshopOperatorContextCanReadChat($chat,$operator))return false;
    $chatOwner = (int)($chat->user_id ?? 0);
    if ($chatOwner > 0 && $chatOwner === $operator['id']) return true;
    return !in_array((int)($chat->dep_id ?? 0), $operator['read_only_departments'], true);
}

/** Filter a conversation batch before deriving any response data or counts. */

function koshopBuildOperatorChatScope($operatorContext, $operatorId, $alias = '') {
    if ($alias !== '' && $alias !== 'c') throw new InvalidArgumentException('Unsupported chat scope alias');
    $prefix = $alias === '' ? '' : $alias . '.';
    $owner = $prefix . 'user_id'; $department = $prefix . 'dep_id'; $status = $prefix . 'status';
    $operatorId = (int)$operatorId;
    // Match the canonical fail-closed metadata boundary for native numeric
    // columns, including NULL/negative rows in grouped/scoped SQL reads.
    $parts = array($owner.' >= 0',$department.' >= 0',$status.' >= 0');
    $params = array();
    $allDepartments = !empty($operatorContext['all_departments']);
    $allowRemote = !empty($operatorContext['allow_open_remote']);
    $allowClosed = !empty($operatorContext['allow_open_closed']);

    if ($allDepartments) {
        if (!$allowRemote) {
            $parts[] = '(' . $owner . ' = 0 OR ' . $owner . ' = ?)';
            $params[] = $operatorId;
        } else {
            $parts[] = '1 = 1';
        }
    } else {
        // LHC grants access to department-less chats, the current operator's
        // own assignments, and chats in assigned departments according to the
        // remote-chat / operator-chat permission bits.
        $scopeParts = array($department . ' = 0', $owner . ' = ?');
        $params[] = $operatorId;
        $departments = array_values(array_unique(array_filter(array_map('intval', (array)($operatorContext['departments'] ?? array())), function ($id) { return $id > 0; })));
        if (count($departments) > 0) {
            $placeholders = implode(',', array_fill(0, count($departments), '?'));
            if ($allowRemote) {
                $scopeParts[] = $department . ' IN (' . $placeholders . ')';
                $params = array_merge($params, $departments);
            } else {
                $scopeParts[] = '(' . $department . ' IN (' . $placeholders . ') AND (' . $owner . ' = 0 OR ' . $owner . ' = ? OR ' . $status . ' = ?))';
                $params = array_merge($params, $departments, array($operatorId, defined('erLhcoreClassModelChat::STATUS_OPERATORS_CHAT') ? (int)constant('erLhcoreClassModelChat::STATUS_OPERATORS_CHAT') : 4));
            }
        }
        $parts[] = '(' . implode(' OR ', $scopeParts) . ')';
    }

    if (!$allowClosed) {
        $parts[] = $status . ' <> ?';
        $params[] = defined('erLhcoreClassModelChat::STATUS_CLOSED_CHAT') ? (int)constant('erLhcoreClassModelChat::STATUS_CLOSED_CHAT') : 2;
    }
    return array('where' => implode(' AND ', $parts), 'params' => $params);
}

/** Select the bounded live inbox window inside the operator's authority,
 * not the newest global chats followed by a filter. Otherwise a busy
 * unrelated department can hide every one of this operator's live chats.
 * Hydration and canonical read checks remain separate safeguards.
 */
function koshopGetOperatorLiveChatIds($operatorContext,$operatorId,$closed,$limit){
    $scope=koshopBuildOperatorChatScope($operatorContext,$operatorId);
    $limit=min(500,max(1,(int)$limit));
    $status=$closed?'status = 2':'status < 2';
    $stmt=ezcDbInstance::get()->prepare('SELECT id FROM lh_chat WHERE ('.$scope['where'].') AND '.$status.' ORDER BY last_msg_id DESC, id DESC LIMIT '.$limit);
    if(!$stmt||$stmt->execute($scope['params'])!==true)
        throw new RuntimeException('Could not select operator live inbox');
    $rows=$stmt->fetchAll(PDO::FETCH_COLUMN);
    if(!is_array($rows)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000')||count($rows)>$limit)
        throw new RuntimeException('Could not fetch operator live inbox');
    $ids=array();
    foreach($rows as $row){
        $id=koshopOperatorNonNegativeId($row);
        if(!$id||isset($ids[$id]))throw new RuntimeException('Invalid operator live inbox ID');
        $ids[$id]=$id;
    }
    return array_values($ids);
}

/** Read-scope identity must not depend on SQL row order or duplicate departments. */
function koshopOperatorReadScopeMatches($before,$after):bool{
    if(!is_array($before)||!is_array($after))return false;
    $identity=static function($context){
        $departments=array_values(array_unique($context['departments']));
        sort($departments,SORT_NUMERIC);
        return array($context['id'],$context['all_departments']!==0,$context['allow_open_remote'],$context['allow_open_closed'],$departments);
    };
    return $identity($before)===$identity($after);
}

/** Apply authorized keyset scope before the history scan budget and ORM hydration. */
function koshopGetOperatorHistoryChatIds($operatorContext,$operatorId,$closed,$beforeId,$limit){
    $scope=koshopBuildOperatorChatScope($operatorContext,$operatorId);
    $where='('.$scope['where'].')';
    $params=$scope['params'];
    if($closed)$where.=' AND status = 2';
    if($beforeId>0){$where.=' AND id < ?';$params[]=$beforeId;}
    $limit=min(100,max(1,(int)$limit));
    $stmt=ezcDbInstance::get()->prepare('SELECT id FROM lh_chat WHERE '.$where.' ORDER BY id DESC LIMIT '.$limit);
    if(!$stmt||$stmt->execute($params)!==true)
        throw new RuntimeException('Could not select scoped conversation history');
    $rows=$stmt->fetchAll(PDO::FETCH_COLUMN);
    if(!is_array($rows)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000')||count($rows)>$limit)
        throw new RuntimeException('Could not fetch scoped conversation history');
    $ids=array();$last=$beforeId>0?$beforeId:null;
    foreach($rows as $row){
        $id=koshopOperatorNonNegativeId($row);
        if(!$id||($last!==null&&$id>=$last))throw new RuntimeException('Invalid scoped history cursor');
        $ids[]=$id;$last=$id;
    }
    return $ids;
}

/** Before returning projections, revalidate a bounded selected ID set against
 * current shop ownership, including transfers after native row hydration. */
function koshopOperatorSelectedIdsStillVisible($operatorContext,$operatorId,$closed,array $ids,$limit):bool{
    if(!$ids)return true;
    if(!in_array($limit,array(100,500),true)||count($ids)>$limit)return false;
    $requested=array();
    foreach($ids as $value){
        $id=koshopOperatorNonNegativeId($value);
        if(!$id||isset($requested[$id]))return false;
        $requested[$id]=$id;
    }
    $scope=koshopBuildOperatorChatScope($operatorContext,$operatorId);
    $where='('.$scope['where'].')';
    if($closed)$where.=' AND status = 2';
    $where.=' AND id IN ('.implode(',',array_fill(0,count($requested),'?')).')';
    $stmt=ezcDbInstance::get()->prepare('SELECT id FROM lh_chat WHERE '.$where);
    if(!$stmt||$stmt->execute(array_merge($scope['params'],array_values($requested)))!==true)
        throw new RuntimeException('Could not verify current conversation ownership');
    $rows=$stmt->fetchAll(PDO::FETCH_COLUMN);
    if(!is_array($rows)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000'))
        throw new RuntimeException('Could not fetch current conversation ownership');
    $visible=array();
    foreach($rows as $row){
        $id=koshopOperatorNonNegativeId($row);
        if(!$id||isset($visible[$id]))throw new RuntimeException('Invalid current conversation ownership');
        $visible[$id]=true;
    }
    foreach($requested as $id)if(!isset($visible[$id]))return false;
    return count($visible)===count($requested);
}
function koshopOperatorHistoryIdsStillVisible($operatorContext,$operatorId,$closed,array $ids):bool{
    return koshopOperatorSelectedIdsStillVisible($operatorContext,$operatorId,$closed,$ids,100);
}
function koshopOperatorLiveIdsStillVisible($operatorContext,$operatorId,array $ids):bool{
    // A normal status change within the seller's scope is not revocation.
    return koshopOperatorSelectedIdsStillVisible($operatorContext,$operatorId,false,$ids,500);
}

function koshopGetOperatorChatBatchPage($operatorId, $beforeId = null, $limit = 500) {
    $operatorContext = koshopLoadOperatorContext($operatorId);
    if ($operatorContext === null) return array('chats'=>array(),'rawCount'=>0,'nextBeforeId'=>null,'hasMore'=>false);
    $scope = koshopBuildOperatorChatScope($operatorContext, $operatorId);
    $where = $scope['where'];
    $params = $scope['params'];
    if ($beforeId !== null && (int)$beforeId > 0) {
        $where = '(' . $where . ') AND id < ?';
        $params[] = (int)$beforeId;
    }
    $limit = min(500, max(1, (int)$limit));
    // Native LHC lh_chat does not define the KoShop legacy identifier
    // property as a SQL column. Unread state is authoritative in
    // chat_variables; do not query a column present only on custom stores.
    $sql = 'SELECT id, user_id, dep_id, status, user_status, chat_variables FROM lh_chat WHERE ' . $where . ' ORDER BY id DESC LIMIT ' . $limit;
    $stmt = ezcDbInstance::get()->prepare($sql);
    if ($stmt === false || !$stmt->execute($params)) {
        throw new RuntimeException('Could not load operator-scoped unread chat batch');
    }
    $rawRows=$stmt->fetchAll(PDO::FETCH_ASSOC);
    if(!is_array($rawRows)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000'))
        throw new RuntimeException('Could not fetch operator-scoped unread chat batch');
    $chats = array_map(function ($row) { return (object)$row; }, $rawRows);
    // Authorization may remove rows from a complete raw batch (including
    // malformed legacy authority metadata). Advance by the raw database
    // boundary, never by the last visible row or visible batch count.
    $rawCount=count($chats);
    $last=$rawCount?end($chats):null;
    $cursor=$last?koshopOperatorNonNegativeId($last->id??null):null;
    if($rawCount&&(!$cursor||($beforeId!==null&&(int)$beforeId>0&&$cursor>=(int)$beforeId)))
        throw new RuntimeException('Operator unread scan cursor did not advance');
    return array('chats'=>koshopFilterChatsForOperator($chats,$operatorId),
        'rawCount'=>$rawCount,'nextBeforeId'=>$cursor,'hasMore'=>$rawCount===$limit);
}
function koshopGetOperatorChatBatch($operatorId,$beforeId=null,$limit=500){
    return koshopGetOperatorChatBatchPage($operatorId,$beforeId,$limit)['chats'];
}

function koshopFilterChatsForOperator($chats, $operatorId) {
    $visible = array();
    foreach ((array)$chats as $chat) {
        if (koshopOperatorCanReadChat($chat, $operatorId)) $visible[] = $chat;
    }
    return $visible;
}

function koshopOperatorDisplayName($operatorId, $fallback = '店铺客服') {
    $operator = koshopLoadOperatorContext($operatorId);
    if ($operator === null) return $fallback;
    $user = $operator['user'];
    foreach (array('chat_nickname', 'name_official', 'name', 'username') as $field) {
        $value = trim((string)($user->$field ?? ''));
        if ($value !== '') return $value;
    }
    return $fallback;
}
