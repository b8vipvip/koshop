<?php

class erLhcoreClassUpdate
{
    const DB_VERSION = 359;
    const LHC_RELEASE = 486;

	public static function doTablesUpdate($definition){
		$updateInformation = self::getTablesStatus($definition);
		$db = ezcDbInstance::get();

        try {
            $db->query('SET GLOBAL innodb_strict_mode=0;');
            $db->query('SET GLOBAL innodb_file_per_table=1;');
            $db->query('SET GLOBAL innodb_large_prefix=1;');
        } catch (Exception $e) {
            //$errorMessages[] = $e->getMessage();
        }

        return self::executeUpdateQueries($updateInformation, $db);
    }

    /**
     * Do not advance the stored DB version if any required migration failed.
     * The old version remains available so the update can be retried safely.
     */
    public static function executeUpdateQueries($updateInformation, $db) {
        $errorMessages = array();
        $migrationFailed = false;
        $versionMarkers = array();

        foreach ($updateInformation as $table => $tableData) {
            if (empty($tableData['error'])) {
                continue;
            }
            if (empty($tableData['queries'])) {
                $migrationFailed = true;
                $errorMessages[] = !empty($tableData['status'])
                    ? (string)$tableData['status']
                    : 'A required database schema check failed without a repair query';
                continue;
            }

            foreach ($tableData['queries'] as $query) {
                $normalizedQuery = strtolower(preg_replace('/\\s+/', ' ', trim((string)$query)));
                $isVersionMarker = strpos($normalizedQuery, 'update `lh_chat_config` set value') === 0
                    && strpos($normalizedQuery, "where `identifier` = 'version_updates'") !== false;

                // Marker writes are always deferred, even if an upstream
                // definition lists them before a later schema conflict.
                if ($isVersionMarker) {
                    $versionMarkers[] = $query;
                    continue;
                }

                try {
                    $db->query($query);
                } catch (Throwable $e) {
                    $migrationFailed = true;
                    $errorMessages[] = $e->getMessage();
                }
            }
        }

        if (count($versionMarkers) > 1) {
            $errorMessages[] = 'DB version marker skipped because more than one marker query was supplied';
        } elseif (count($versionMarkers) === 1) {
            if ($migrationFailed) {
                $errorMessages[] = 'DB version marker skipped because one or more migration queries failed';
            } else {
                try { $db->query($versionMarkers[0]); }
                catch (Throwable $e) { $errorMessages[] = $e->getMessage(); }
            }
        }
        return $errorMessages;
    }

	    /**
     * Compare SHOW INDEX rows with exact required ordered columns and uniqueness.
     * Incompatible same-name indexes are reported, never dropped or replaced automatically.
     */
    public static function reconcileIndexDefinitions($indexRows, $requiredIndexes) {
        $grouped = array();
        foreach ((array)$indexRows as $row) {
            $name = (string)($row['Key_name'] ?? $row['key_name'] ?? '');
            if ($name === '') continue;
            $grouped[$name][] = array(
                'sequence' => (int)($row['Seq_in_index'] ?? $row['seq_in_index'] ?? 0),
                'column' => (string)($row['Column_name'] ?? $row['column_name'] ?? ''),
                'non_unique' => (int)($row['Non_unique'] ?? $row['non_unique'] ?? 1),
                'full_column' => (array_key_exists('Sub_part', $row) && $row['Sub_part'] === null)
                    || (!array_key_exists('Sub_part', $row) && array_key_exists('sub_part', $row) && $row['sub_part'] === null),
                'index_type' => strtoupper((string)($row['Index_type'] ?? $row['index_type'] ?? '')),
            );
        }
        foreach ($grouped as &$rows) {
            usort($rows, function ($a, $b) { return $a['sequence'] <=> $b['sequence']; });
        }
        unset($rows);

        $missing = array();
        $conflicts = array();
        foreach ((array)$requiredIndexes as $name => $expected) {
            $name = (string)$name;
            if (!isset($grouped[$name])) {
                $missing[$name] = (string)$expected['sql'];
                continue;
            }
            $actual = $grouped[$name];
            $actualColumns = array_column($actual, 'column');
            $expectedColumns = array_values((array)$expected['columns']);
            $expectedNonUnique = !empty($expected['unique']) ? 0 : 1;
            $uniqueMatches = count($actual) > 0;
            foreach ($actual as $part) {
                if ($part['non_unique'] !== $expectedNonUnique) {
                    $uniqueMatches = false;
                    break;
                }
            }
            $fullIndexMatches = array_column($actual, 'sequence') === range(1, count($expectedColumns));
            foreach ($actual as $part) {
                if (!$part['full_column'] || $part['index_type'] !== 'BTREE') $fullIndexMatches = false;
            }
            if ($actualColumns !== $expectedColumns || !$uniqueMatches || !$fullIndexMatches) {
                $actualDescription = implode(', ', $actualColumns)
                    . '; ' . ($uniqueMatches ? 'uniqueness matches' : 'uniqueness mismatch')
                    . '; ' . ($fullIndexMatches ? 'full BTREE parts match' : 'prefix, sequence or index type mismatch');
                $expectedDescription = implode(', ', $expectedColumns)
                    . '; ' . (!empty($expected['unique']) ? 'UNIQUE' : 'NON-UNIQUE');
                $conflicts[$name] = $name . ' expected [' . $expectedDescription
                    . '] but found [' . $actualDescription . ']';
            }
        }
        return array('missing' => $missing, 'conflicts' => $conflicts);
    }

    /** Existing KoShop-owned tables must match the transactional runtime contract.
     * Unknown/incompatible definitions are conflicts, never automatic destructive repair.
     */
    public static function reconcileKoshopTableColumns($rows, $required) {
        $columns = array();
        foreach ((array)$rows as $row) {
            $row = array_change_key_case($row, CASE_LOWER);
            $field = (string)($row['field'] ?? '');
            if ($field !== '') $columns[$field][] = $row;
        }
        $conflicts = array();
        foreach ($required as $name => $spec) {
            if (count($columns[$name] ?? array()) !== 1) {
                $conflicts[$name] = 'missing or duplicate column metadata';
                continue;
            }
            $actual = $columns[$name][0];
            $type = strtolower(trim((string)($actual['type'] ?? '')));
            // MariaDB exposes integer display widths; MySQL may omit them.
            $type = preg_replace('/\\b(bigint|tinyint|int)\\(\\d+\\)/', '$1', $type);
            $extra = strtolower(trim((string)($actual['extra'] ?? '')));
            $nullable = strtoupper((string)($actual['null'] ?? ''));
            if ($type !== $spec[0] || $nullable !== ($spec[1] ? 'YES' : 'NO')
                || $extra !== (!empty($spec[2]) ? 'auto_increment' : '')
                || (!empty($spec[3]) && (!array_key_exists('default', $actual) || (string)$actual['default'] !== '0'))) {
                $conflicts[$name] = 'incompatible type, nullability, auto increment or required default';
            }
        }
        return $conflicts;
    }

    public static function koshopTableColumnContract($table) {
        $id = array('bigint unsigned', false, true);
        $int = array('bigint unsigned', false);
        $zero = array('bigint unsigned', false, false, true);
        $specs = array(
            'lh_koshop_message_idempotency' => array(
                'id' => $id, 'chat_id' => $int, 'action' => array('varchar(16)', false),
                'request_id' => array('varchar(128)', false), 'payload_hash' => array('char(64)', false),
                'message_id' => $zero, 'response_json' => array('longtext', true),
                'created_at' => $int, 'updated_at' => $int
            ),
            'lh_koshop_media_uploads' => array(
                'id' => $id, 'upload_id' => array('char(32)', false), 'chat_id' => $int,
                'request_id' => array('varchar(128)', false), 'file_name' => array('varchar(255)', false),
                'thumbnail_name' => array('varchar(255)', true), 'state' => array('tinyint unsigned', false, false, true),
                'created_at' => $int, 'updated_at' => $int
            ),
            'lh_koshop_unread_cache' => array(
                'id' => array('tinyint unsigned', false), 'unread_count' => $zero, 'refreshed_at' => $zero,
                'refresh_count' => $zero, 'generation' => $zero
            )
        );
        return $specs[$table] ?? array();
    }

    // A request token is an opaque, case-sensitive value. Changing only
    // utf8mb4 collation preserves existing bytes while relaxing equality.
    public static function koshopRequestIdCollationMigration($db,$table) {
        if (!in_array($table,array('lh_koshop_message_idempotency','lh_koshop_media_uploads'),true))
            return array('error'=>true,'status'=>'Unrecognized Koshop request-token table','queries'=>array());
        $conflict=array('error'=>true,'status'=>'Koshop request-token column metadata requires manual review: '.$table,'queries'=>array());
        try {
            $rows=$db->query('SHOW FULL COLUMNS FROM `'.$table.'`')->fetchAll(PDO::FETCH_ASSOC);
            $matches=array();
            foreach($rows as $row){
                $row=array_change_key_case($row,CASE_LOWER);
                if(($row['field']??null)==='request_id')$matches[]=$row;
            }
            if(count($matches)!==1)return $conflict;
            $column=$matches[0];
            if (strtolower((string)($column['type']??''))!=='varchar(128)'||
                strtoupper((string)($column['null']??''))!=='NO'||(string)($column['extra']??'')!==''||
                ($column['default']??null)!==null||(string)($column['comment']??'')!=='')return $conflict;
            $collation=strtolower((string)($column['collation']??''));
            if($collation==='utf8mb4_bin')return array('error'=>false,'status'=>'Exact request-token collation ready','queries'=>array());
            // Only same-charset collation changes are automatic. Do not
            // guess how to convert an operator-customized encoding/type.
            if(!preg_match('/^utf8mb4_[a-z0-9_]+$/D',$collation))return $conflict;
            return array('error'=>true,'status'=>'Koshop exact request-token collation migration required: '.$table,
                'queries'=>array('ALTER TABLE `'.$table.'` MODIFY COLUMN `request_id` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;'));
        }catch(Throwable $e){return $conflict;}
    }

    public static function verifyKoshopExistingTable($db, $table, &$tablesStatus) {
        $required = self::koshopTableColumnContract($table);
        if (!$required) return false; // never interpolate arbitrary table input
        $conflicts = array();
        try {
            $status = $db->query("SHOW TABLE STATUS WHERE Name = '" . $table . "'")->fetch(PDO::FETCH_ASSOC);
            $status = is_array($status) ? array_change_key_case($status, CASE_LOWER) : array();
            if (strtolower((string)($status['engine'] ?? '')) !== 'innodb') $conflicts['engine'] = 'InnoDB required';
            $rows = $db->query('SHOW COLUMNS FROM `' . $table . '`')->fetchAll(PDO::FETCH_ASSOC);
            $conflicts += self::reconcileKoshopTableColumns($rows, $required);
            $primary = self::reconcileIndexDefinitions($db->query('SHOW INDEX FROM `' . $table . '`')->fetchAll(PDO::FETCH_ASSOC),
                array('PRIMARY' => array('columns' => array('id'), 'unique' => true, 'sql' => '')));
            if (!empty($primary['missing']) || !empty($primary['conflicts'])) $conflicts['primary'] = 'full unique primary key on id required';
        } catch (Throwable $e) {
            $conflicts['metadata'] = 'table metadata could not be verified';
        }
        if (!$conflicts) return true;
        // The generic local/remote schema comparison may also have queued
        // changes to this existing owned table. Leave it for manual review.
        unset($tablesStatus[$table]);
        $tablesStatus['koshop_table_contract_conflicts_' . $table] = array(
            'error' => true, 'status' => 'Koshop table requires manual schema repair: ' . $table . ' (' . implode(', ', array_keys($conflicts)) . ')',
            'queries' => array()
        );
        return false;
    }

    public static function getTablesStatus($definition){
		$db = ezcDbInstance::get();
		
		$tablesStatus = array();
		
		// Get archive tables		
		$archives = erLhcoreClassModelChatArchiveRange::getList(array('ignore_fields' => array('year_month','range_from','range_to','older_than','last_id','first_id'),'offset' => 0, 'limit' => 1000000,'sort' => 'id ASC'));
			
		if (isset($definition['tables']['lh_chat']) && isset($definition['tables']['lh_msg']))
		{
    		// Update archives tables also
    		foreach ($archives as $archive) {
    		    $archive->setTables();
    		    $definition['tables'][erLhcoreClassModelChatArchiveRange::$archiveTable] = $definition['tables']['lh_chat'];
    		    $definition['tables'][erLhcoreClassModelChatArchiveRange::$archiveMsgTable] = $definition['tables']['lh_msg'];
    		    $definition['tables'][erLhcoreClassModelChatArchiveRange::$archiveChatParticipantTable] = $definition['tables']['lh_chat_participant'];
    		    $definition['tables'][erLhcoreClassModelChatArchiveRange::$archiveChatSubjectTable] = $definition['tables']['lh_abstract_subject_chat'];
    		    $definition['tables_create'][erLhcoreClassModelChatArchiveRange::$archiveChatParticipantTable] = str_replace('`lh_chat_participant`',"`".erLhcoreClassModelChatArchiveRange::$archiveChatParticipantTable."`",$definition['tables_create']['lh_chat_participant']);
    		    $definition['tables_create'][erLhcoreClassModelChatArchiveRange::$archiveChatSubjectTable] = str_replace('`lh_abstract_subject_chat`',"`".erLhcoreClassModelChatArchiveRange::$archiveChatSubjectTable."`",$definition['tables_create']['lh_abstract_subject_chat']);
    		}
		}

        try {
            $archives = \LiveHelperChat\Models\mailConv\Archive\Range::getList(array('ignore_fields' => array('name','year_month','range_from','range_to','older_than','last_id','first_id'),'offset' => 0, 'limit' => 1000000,'sort' => 'id ASC'));
        } catch (Exception $e) {
            $archives = [];
        }

		if (isset($definition['tables']['lhc_mailconv_conversation']))
		{
    		// Update archives tables also
    		foreach ($archives as $archive) {
    		    $archive->setTables();
    		    $definition['tables'][\LiveHelperChat\Models\mailConv\Archive\Range::$archiveConversationTable] = $definition['tables']['lhc_mailconv_conversation'];
    		    $definition['tables'][\LiveHelperChat\Models\mailConv\Archive\Range::$archiveConversationFileTable] = $definition['tables']['lhc_mailconv_file'];
    		}
		}

		if (isset($definition['tables_collation'])){
            foreach ($definition['tables_collation'] as $table => $dataTableCollation) {
                $tablesStatus[$table] = array('error' => false, 'status' => '', 'queries' => array());
                try {
                    $stmt = $db->prepare("show table status like '{$table}'");
                    $stmt->execute();
                    $tableData = $stmt->fetch(PDO::FETCH_ASSOC);

                    if (!empty($tableData) && $tableData['collation'] != $dataTableCollation) {
                        $tablesStatus[$table]['queries'][] = "ALTER TABLE `{$table}` COMMENT='' COLLATE '{$dataTableCollation}';";
                        $tablesStatus[$table]['error'] = true;
                        $tablesStatus[$table]['status'] = "{$table} collation {$tableData['collation']} mismatch expected {$dataTableCollation}";
                    }

                } catch (Exception $e) {
                    // Just not existing table perhaps
                }
            }
        }

		foreach ($definition['tables'] as $table => $tableDefinition) {
            // KoShop-owned tables are reconciled by the explicit contracts and
            // migrations below. A remote generic definition must not revert
            // the request-token collation or drop owned columns/indexes.
            if (self::koshopTableColumnContract($table)) continue;

		    if (!isset( $tablesStatus[$table])) {
                $tablesStatus[$table] = array('error' => false, 'status' => '', 'queries' => array());
            }

			try {
				$sql = 'SHOW FULL COLUMNS FROM '.$table;

				$stmt = $db->prepare($sql);
				$stmt->execute();
				$columnsData = $stmt->fetchAll(PDO::FETCH_ASSOC);				
				$columnsDesired = (array)$tableDefinition;

				$status = array();
				$fieldsHandled = array();
				$existingColumns = array();
				
				foreach ($columnsData as $column) {
				    $existingColumns[] = $column['field'];
				}

				foreach ($columnsData as $column) {
					if (isset($definition['tables_alter'][$table][$column['field']])) {
					    
					    if (!in_array($definition['tables_alter'][$table][$column['field']]['new'], $existingColumns)) {
    						$status[] = '['.$column['field'] . "] field will be renamed";
    						$tablesStatus[$table]['queries'][] = $definition['tables_alter'][$table][$column['field']]['sql'];
    						$fieldsHandled[] = $definition['tables_alter'][$table][$column['field']]['new'];
					    } else {
					        $status[] = '['.$column['field'] . "] field will be dropped";
					        $tablesStatus[$table]['queries'][] = "ALTER TABLE `{$table}` DROP `{$column['field']}`,COMMENT=''";
					    }
					}

					if (isset($definition['tables_drop_column'][$table])) {
					    if (in_array($column['field'], $definition['tables_drop_column'][$table])) {
    						$status[] = '['.$column['field'] . "] field will be dropped";
                            $tablesStatus[$table]['queries'][] = "ALTER TABLE `{$table}` DROP `{$column['field']}`,COMMENT=''";
					    }
					}
				}

				$tableDataChanged = false;
				$queriesChangeType = array();

				foreach ($columnsDesired as $columnDesired) {
					$columnFound = false;
					$typeMatch = true;
					$collationMatch = true;
					foreach ($columnsData as $column) {
						if ($columnDesired['field'] == $column['field']) {
							$columnFound = true;

                            if (($columnDesired['type'] != $column['type'] && strpos($column['type'],'(') !== false) || (strpos($column['type'],'(') === false && explode('(',$columnDesired['type'])[0] != explode(' ',$column['type'])[0])) {
								$typeMatch = false;
							}

                            if (!($columnDesired['default'] === "null" && $column['default'] === null) && trim((string)$columnDesired['default'],"'") != trim((string)$column['default'],"'")) {
								$typeMatch = false;
							}

							if ($column['collation'] != '' && isset($columnDesired['collation']) && $columnDesired['collation'] != $column['collation']) {
                                $typeMatch = $collationMatch = false;
							}
						}


					}

					if ($typeMatch == false) {
                        $tableDataChanged = true;

						$tablesStatus[$table]['error'] = true;
						$status[] = "[{$columnDesired['field']}] column type/collation is not correct";

						$extra = '';
						if ($columnDesired['extra'] == 'auto_increment') {
						    $extra = ' AUTO_INCREMENT';
						} elseif ($columnDesired['default'] === "null") {
                            $extra = " DEFAULT NULL";
                        } elseif ($columnDesired['default'] !== null) {
                            $extra = " DEFAULT '{$columnDesired['default']}'";
                        }

						$collation = '';
                        if ($collationMatch == false) {
                            $collation = " COLLATE '".$columnDesired['collation']."' ";
                        }

                        $queriesChangeType[] = "CHANGE `{$columnDesired['field']}` `{$columnDesired['field']}` {$columnDesired['type']}{$collation} NOT NULL{$extra}";
					}
					
					if ($columnFound == false && !in_array($columnDesired['field'], $fieldsHandled)) {
						
						$tablesStatus[$table]['error'] = true;
						$status[] = "[{$columnDesired['field']}] column was not found";
						
						$default = '';
                        $isNull = false;
						if ($columnDesired['default'] === "null") {
                            $default = " DEFAULT NULL";
                            $isNull = true;
                        } else if ($columnDesired['default'] !== null) {
							$default = " DEFAULT '{$columnDesired['default']}'";
						}
								
						$tablesStatus[$table]['queries'][] = "ALTER TABLE `{$table}`
						ADD `{$columnDesired['field']}` {$columnDesired['type']} ". ($isNull === false ? 'NOT' : '') ." NULL{$default},
						COMMENT='';";

						if (isset($columnDesired['post_query']) && !empty($columnDesired['post_query'])) {
                            $tablesStatus[$table]['queries'][] = $columnDesired['post_query'];
                        }

					}					
				}

				if ($tableDataChanged == true) {
                    $tablesStatus[$table]['queries'][] = "ALTER TABLE `{$table}` " . implode(', ', $queriesChangeType) . ';';
                }
				
				if (!empty($status)) {
					$tablesStatus[$table]['status'] = implode(", ", $status);
					$tablesStatus[$table]['error'] = true;
				}
								
			} catch (Exception $e) {
		        if (isset($definition['tables_create'][$table]))
                {
                    $tablesStatus[$table]['error'] = true;
                    $tablesStatus[$table]['status'] = "table does not exists";
                    $tablesStatus[$table]['queries'][] = $definition['tables_create'][$table];
                }
			}			
		}
		
		foreach ($definition['tables_indexes'] as $table => $dataTableIndex) {		    
		    try {
    		    $sql = 'SHOW INDEX FROM '.$table;
    		    $stmt = $db->prepare($sql);
    		    $stmt->execute();
    		    $columnsData = $stmt->fetchAll(PDO::FETCH_ASSOC); 
    		    $status = array();
    		       		    
    		    $existingIndexes = array();
    		    foreach ($columnsData as $indexData) {
    		        $existingIndexes[] = $indexData['key_name'];
    		    }
    		    
    		    $existingIndexes = array_unique($existingIndexes);
    		    
    		    $newIndexes = array_diff(array_keys($dataTableIndex['new']), $existingIndexes);
    		    
    		    foreach ($newIndexes as $newIndex) {
    		        $tablesStatus[$table]['queries'][] = $dataTableIndex['new'][$newIndex];
    		        $status[] = "{$newIndex} index was not found";
    		    }
    		    
    		    $removeIndexes = array_intersect($dataTableIndex['old'], $existingIndexes);
    		   
    		    foreach ($removeIndexes as $removeIndex) {
                    array_unshift($tablesStatus[$table]['queries'],"ALTER TABLE `{$table}` DROP INDEX `{$removeIndex}`;");
    		        $tablesStatus[$table]['error'] = true;
    		        $status[] = "{$removeIndex} legacy index was found";
    		    }
    		    
    		    if (!empty($status)) {
    		        $tablesStatus[$table]['status'] = implode(", ", $status);
    		        $tablesStatus[$table]['error'] = true;
    		    }
    		    
		    } catch (Exception $e) {		        
		        // Just not existing table perhaps
		    }	    
		}



		// Koshop unread-count optimization must be applied even when the admin
        // updater is configured to use the upstream (remote) LHC schema JSON.
        // The local schema also declares this index; avoid scheduling it twice.
        try {
            $stmt = $db->prepare('SHOW INDEX FROM lh_msg');
            $stmt->execute();
            $reconciliation = self::reconcileIndexDefinitions($stmt->fetchAll(PDO::FETCH_ASSOC), array(
                'chat_user_id_id' => array('columns' => array('chat_id', 'user_id', 'id'), 'unique' => false,
                    'sql' => "ALTER TABLE `lh_msg` ADD INDEX `chat_user_id_id` (`chat_id`, `user_id`, `id`);")
            ));
            $alreadyScheduled = false;
            foreach (($tablesStatus['lh_msg']['queries'] ?? array()) as $scheduledQuery) {
                if (strpos($scheduledQuery, 'ADD INDEX `chat_user_id_id`') !== false) {
                    $alreadyScheduled = true;
                    break;
                }
            }
            if (isset($reconciliation['missing']['chat_user_id_id']) && !$alreadyScheduled) {
                $tablesStatus['lh_msg']['queries'][] = $reconciliation['missing']['chat_user_id_id'];
                $tablesStatus['lh_msg']['status'] = trim(($tablesStatus['lh_msg']['status'] ?? '') . ', chat_user_id_id index was not found', ', ');
                $tablesStatus['lh_msg']['error'] = true;
            }
            if (!empty($reconciliation['conflicts'])) {
                $tablesStatus['koshop_index_definition_conflicts_unread'] = array(
                    'error' => true,
                    'status' => 'Koshop unread index definition requires manual repair: ' . implode('; ', array_values($reconciliation['conflicts'])),
                    'queries' => array()
                );
            }
        } catch (Exception $e) {
            // The regular table checks report a missing lh_msg table separately.
        }

        // Koshop seller message idempotency is a required part of the send path.
        // Check it independently of the selected local/remote LHC schema definition.
        try {
            $stmt = $db->query("SHOW TABLES LIKE 'lh_koshop_message_idempotency'");
            $idempotencyTableExists = $stmt && $stmt->fetchColumn() !== false;
        } catch (Exception $e) {
            $idempotencyTableExists = false;
        }
        if (!$idempotencyTableExists) {
            $tablesStatus['lh_koshop_message_idempotency'] = array(
                'error' => true,
                'status' => 'Koshop seller message idempotency table was not found',
                'queries' => array(
                    "CREATE TABLE IF NOT EXISTS `lh_koshop_message_idempotency` (\n  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,\n  `chat_id` bigint(20) unsigned NOT NULL,\n  `action` varchar(16) NOT NULL,\n  `request_id` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `payload_hash` char(64) NOT NULL,\n  `message_id` bigint(20) unsigned NOT NULL DEFAULT 0,\n  `response_json` longtext DEFAULT NULL,\n  `created_at` bigint(20) unsigned NOT NULL,\n  `updated_at` bigint(20) unsigned NOT NULL,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `chat_action_request` (`chat_id`, `action`, `request_id`),\n  KEY `created_at` (`created_at`),\n  KEY `message_id` (`message_id`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;"
                )
            );
        } elseif (self::verifyKoshopExistingTable($db, 'lh_koshop_message_idempotency', $tablesStatus)) {
            $collation=self::koshopRequestIdCollationMigration($db,'lh_koshop_message_idempotency');
            if($collation['error'])$tablesStatus['koshop_request_id_collation_idempotency']=$collation;
            $stmt = $db->query('SHOW INDEX FROM `lh_koshop_message_idempotency`');
            $reconciliation = self::reconcileIndexDefinitions($stmt->fetchAll(PDO::FETCH_ASSOC), array(
                'chat_action_request' => array('columns' => array('chat_id', 'action', 'request_id'), 'unique' => true, 'sql' => "ALTER TABLE `lh_koshop_message_idempotency` ADD UNIQUE KEY `chat_action_request` (`chat_id`, `action`, `request_id`);"),
                'created_at' => array('columns' => array('created_at'), 'unique' => false, 'sql' => "ALTER TABLE `lh_koshop_message_idempotency` ADD KEY `created_at` (`created_at`);"),
                'message_id' => array('columns' => array('message_id'), 'unique' => false, 'sql' => "ALTER TABLE `lh_koshop_message_idempotency` ADD KEY `message_id` (`message_id`);")
            ));
            if (!empty($reconciliation['missing'])) {
                $tablesStatus['lh_koshop_message_idempotency'] = array(
                    'error' => true,
                    'status' => 'Koshop seller message idempotency indexes missing: ' . implode(', ', array_keys($reconciliation['missing'])),
                    'queries' => array_values($reconciliation['missing'])
                );
            }
            if (!empty($reconciliation['conflicts'])) {
                $tablesStatus['koshop_index_definition_conflicts_idempotency'] = array(
                    'error' => true,
                    'status' => 'Koshop idempotency index definitions require manual repair: ' . implode('; ', array_values($reconciliation['conflicts'])),
                    'queries' => array()
                );
            }
        }

        // The unread cache is optional until DB_VERSION 356 completes; the API
        // falls back to the bounded legacy scan when this table or its seed row is unavailable.
        $unreadCacheReady = false;
        $unreadCacheConflict = false;
        $unreadCacheTableExists = false;
        try {
            $stmt = $db->query("SHOW TABLES LIKE 'lh_koshop_unread_cache'");
            $unreadCacheTableExists = $stmt && $stmt->fetchColumn() !== false;
            if ($unreadCacheTableExists && !self::verifyKoshopExistingTable($db, 'lh_koshop_unread_cache', $tablesStatus)) {
                $unreadCacheConflict = true;
            } elseif ($unreadCacheTableExists) {
                $rowCount = $db->query("SELECT COUNT(*) FROM `lh_koshop_unread_cache` WHERE `id` = 1")->fetchColumn();
                $unreadCacheReady = (int)$rowCount > 0;
            }
        } catch (Exception $e) {
            $unreadCacheReady = false;
            if ($unreadCacheTableExists) {
                $unreadCacheConflict = true;
                $tablesStatus['koshop_unread_seed_check_failed'] = array('error' => true,
                    'status' => 'Koshop unread cache seed could not be verified', 'queries' => array());
            }
        }
        if (!$unreadCacheReady && !$unreadCacheConflict) {
            $tablesStatus['lh_koshop_unread_cache'] = array(
                'error' => true,
                'status' => 'Koshop shared unread cache table or seed row was not found',
                'queries' => array(
                    "CREATE TABLE IF NOT EXISTS `lh_koshop_unread_cache` (
  `id` tinyint(3) unsigned NOT NULL,
  `unread_count` bigint(20) unsigned NOT NULL DEFAULT 0,
  `refreshed_at` bigint(20) unsigned NOT NULL DEFAULT 0,
  `refresh_count` bigint(20) unsigned NOT NULL DEFAULT 0,
  `generation` bigint(20) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;",
                    "INSERT IGNORE INTO `lh_koshop_unread_cache` (`id`) VALUES (1);"
                )
            );
        }


        // Pending seller media uploads are durably tracked so cron can reclaim
        // files left behind by a killed PHP process. Attached rows are retained.
        $mediaUploadTableReady = false;
        try {
            $stmt = $db->query("SHOW TABLES LIKE 'lh_koshop_media_uploads'");
            $mediaUploadTableReady = $stmt && $stmt->fetchColumn() !== false;
        } catch (Exception $e) {
            $mediaUploadTableReady = false;
        }
        if (!$mediaUploadTableReady) {
            $tablesStatus['lh_koshop_media_uploads'] = array(
                'error' => true,
                'status' => 'Koshop seller media upload reconciliation table was not found',
                'queries' => array(
                    "CREATE TABLE IF NOT EXISTS `lh_koshop_media_uploads` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `upload_id` char(32) NOT NULL,
  `chat_id` bigint(20) unsigned NOT NULL,
  `request_id` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `file_name` varchar(255) NOT NULL,
  `thumbnail_name` varchar(255) DEFAULT NULL,
  `state` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `created_at` bigint(20) unsigned NOT NULL,
  `updated_at` bigint(20) unsigned NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `upload_id` (`upload_id`),
  KEY `state_created` (`state`, `created_at`),
  KEY `state_updated` (`state`, `updated_at`, `id`),
  KEY `chat_request` (`chat_id`, `request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;"
                )
            );
        }


        // Attached upload manifests are metadata-only retention records. Add an
        // index for bounded state=1 purge without scanning the full manifest.
        if ($mediaUploadTableReady && self::verifyKoshopExistingTable($db, 'lh_koshop_media_uploads', $tablesStatus)) {
            $collation=self::koshopRequestIdCollationMigration($db,'lh_koshop_media_uploads');
            if($collation['error'])$tablesStatus['koshop_request_id_collation_media']=$collation;
            $stmt = $db->query('SHOW INDEX FROM `lh_koshop_media_uploads`');
            $reconciliation = self::reconcileIndexDefinitions($stmt->fetchAll(PDO::FETCH_ASSOC), array(
                'upload_id' => array('columns' => array('upload_id'), 'unique' => true, 'sql' => "ALTER TABLE `lh_koshop_media_uploads` ADD UNIQUE KEY `upload_id` (`upload_id`);"),
                'state_created' => array('columns' => array('state', 'created_at'), 'unique' => false, 'sql' => "ALTER TABLE `lh_koshop_media_uploads` ADD KEY `state_created` (`state`, `created_at`);"),
                'chat_request' => array('columns' => array('chat_id', 'request_id'), 'unique' => false, 'sql' => "ALTER TABLE `lh_koshop_media_uploads` ADD KEY `chat_request` (`chat_id`, `request_id`);"),
                'state_updated' => array('columns' => array('state', 'updated_at', 'id'), 'unique' => false, 'sql' => "ALTER TABLE `lh_koshop_media_uploads` ADD KEY `state_updated` (`state`, `updated_at`, `id`);")
            ));
            if (!empty($reconciliation['missing'])) {
                $tablesStatus['lh_koshop_media_uploads_index'] = array(
                    'error' => true,
                    'status' => 'Koshop media upload indexes missing: ' . implode(', ', array_keys($reconciliation['missing'])),
                    'queries' => array_values($reconciliation['missing'])
                );
            }
            if (!empty($reconciliation['conflicts'])) {
                $tablesStatus['koshop_index_definition_conflicts_media'] = array(
                    'error' => true,
                    'status' => 'Koshop media index definitions require manual repair: ' . implode('; ', array_values($reconciliation['conflicts'])),
                    'queries' => array()
                );
            }
        }


foreach ($definition['tables_data'] as $table => $dataTable) {
			$tableIdentifier = $definition['tables_data_identifier'][$table];
			
			$status = array();
			// Check that table has all required records
			foreach ($dataTable as $record) {	

				try {
					$sql = "SELECT COUNT(*) as total_records FROM `{$table}` WHERE `{$tableIdentifier}` = :identifier_value";
					$stmt = $db->prepare($sql);
					$stmt->bindValue(':identifier_value',$record[$tableIdentifier]);
					$stmt->execute();
					$columnsData = $stmt->fetchColumn();
					if ($columnsData == 0){
						$status[] = "Record with identifier {$tableIdentifier} = {$record[$tableIdentifier]} was not found";
						
						$columns = array();
						$values = array();
						foreach ($record as $column => $value) {
							$columns[] = '`' . $column . '`';
							$values[] = $db->quote($value);
						}					
						$tablesStatus[$table]['queries'][] = "INSERT INTO `{$table}` (".implode(',', $columns).") VALUES (".implode(',', $values).")";					
					}
				} catch (Exception $e) {
					
					$status[] = "Record with identifier {$tableIdentifier} = {$record[$tableIdentifier]} was not found";
					
					$columns = array();
					$values = array();
					foreach ($record as $column => $value) {
						$columns[] = '`' . $column . '`';
						$values[] = $db->quote($value);
					}
					$tablesStatus[$table]['queries'][] = "INSERT INTO `{$table}` (".implode(',', $columns).") VALUES (".implode(',', $values).")";										
					// Perhaps table does not exists
				}			
			}
			
			if (!empty($status)){
				$tablesStatus[$table]['status'] .= implode(", ", $status);
				$tablesStatus[$table]['error'] = true;
			}
		}

        erLhcoreClassModelChatConfig::$disableCache = true;

        $versionOption = erLhcoreClassModelChatConfig::fetch('version_updates');
        $version_updates = $versionOption->current_value;
        if (empty($version_updates) && !is_numeric($version_updates)) {
            $versionOption->explain = '';
            $versionOption->type = 0;
            $versionOption->hidden = 1;
            $versionOption->identifier = 'version_updates';
            $version_updates = $versionOption->value = 327;
            $versionOption->saveThis();
        }

        if (isset($definition['version_updates'])) {
            foreach ($definition['version_updates'] as $version => $queries) {
                if ((int)$version > (int)$version_updates) {
                    foreach ($queries as $query) {
                        $tablesStatus['update_queries']['queries'][] = $query;
                        $tablesStatus['update_queries']['error'] = true;
                        $tablesStatus['update_queries']['status'] = 'Version migrate queries required';
                    }
                }
            }
        }

        static $versionCompared = false;

        if ($versionCompared === false && $version_updates < self::DB_VERSION) {
            $versionCompared = true;
            $tablesStatus['update_queries']['queries'][] = "UPDATE `lh_chat_config` SET value = '" . self::DB_VERSION . "' WHERE `identifier` = 'version_updates' LIMIT 1;";
            $tablesStatus['update_queries']['error'] = true;
            $tablesStatus['update_queries']['status'] = 'Version migrate queries required';
        }

		return $tablesStatus;
	}
}

?>
