package authz

import (
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"sync"

	"github.com/casbin/casbin/v3"
	"github.com/casbin/casbin/v3/model"
	"github.com/casbin/casbin/v3/util"
	gormadapter "github.com/casbin/gorm-adapter/v3"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	apiV1Prefix     = "/api/v1"
	casbinTableName = "casbin_rule"
	adminSubjectFmt = "admin:%d"
	rolePrefix      = "role:"
	roleAnchor      = "role:__anchor__"
)

const defaultRBACModel = `
[request_definition]
r = sub, obj, act

[policy_definition]
p = sub, obj, act

[role_definition]
g = _, _

[policy_effect]
e = some(where (p.eft == allow))

[matchers]
m = (g(r.sub, p.sub) || r.sub == p.sub) && keyMatch2(r.obj, p.obj) && (r.act == p.act || p.act == "*")
`

// Policy 权限策略
type Policy struct {
	Subject string `json:"subject"`
	Object  string `json:"object"`
	Action  string `json:"action"`
}

// Service Casbin 授权服务
// 统一封装策略加载、授权判定与策略管理逻辑
type Service struct {
	policyMu sync.RWMutex
	db *gorm.DB
	policyHealthy bool
	enforcer *casbin.SyncedEnforcer
}

// NewService 创建授权服务
func NewService(db *gorm.DB) (*Service, error) {
	if db == nil {
		return nil, fmt.Errorf("authz db is nil")
	}

	adapter, err := gormadapter.NewAdapterByDBUseTableName(db, "", casbinTableName)
	if err != nil {
		return nil, fmt.Errorf("create authz adapter failed: %w", err)
	}

	m, err := model.NewModelFromString(defaultRBACModel)
	if err != nil {
		return nil, fmt.Errorf("load authz model failed: %w", err)
	}

	enforcer, err := casbin.NewSyncedEnforcer(m, adapter)
	if err != nil {
		return nil, fmt.Errorf("init authz enforcer failed: %w", err)
	}
	enforcer.AddFunction("keyMatch2", util.KeyMatch2Func)
	enforcer.EnableAutoSave(true)

	if err := enforcer.LoadPolicy(); err != nil {
		return nil, fmt.Errorf("load authz policy failed: %w", err)
	}

	return &Service{enforcer: enforcer, db: db, policyHealthy: true}, nil
}

// Enforcer 返回底层 enforcer（供策略管理模块复用）
func (s *Service) Enforcer() *casbin.SyncedEnforcer {
	if s == nil {
		return nil
	}
	return s.enforcer
}

// Enforce 执行授权判断
func (s *Service) Enforce(sub, obj, act string) (bool, error) {
	if s == nil || s.enforcer == nil {
		return false, fmt.Errorf("authz service unavailable")
	}
	// A local policy cache is never authoritative across API processes.
	// Compare the exact durable policy snapshot under a shared lock; stable
	// policies avoid rebuilding Casbin's model. On change, recheck under the
	// writer lock and reload before any enforcement.
	s.policyMu.RLock()
	if !s.policyHealthy { s.policyMu.RUnlock(); return false, fmt.Errorf("authz policy reload required") }
	matches, err := s.policyMatchesStorageLocked()
	if err != nil { s.policyMu.RUnlock(); return false, err }
	if matches {
		result, err := s.enforcer.Enforce(strings.TrimSpace(sub), NormalizeObject(obj), NormalizeAction(act))
		s.policyMu.RUnlock()
		return result, err
	}
	s.policyMu.RUnlock()
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.ensurePolicyCurrentLocked(); err != nil { return false,err }
	return s.enforcer.Enforce(strings.TrimSpace(sub), NormalizeObject(obj), NormalizeAction(act))
}

// EnforceAdmin 按管理员 ID 判定授权
func (s *Service) EnforceAdmin(adminID uint, obj, act string) (bool, error) {
	return s.Enforce(SubjectForAdmin(adminID), obj, act)
}

// ReloadPolicy 重新加载策略
func (s *Service) ReloadPolicy() error {
	if s == nil || s.enforcer == nil {
		return fmt.Errorf("authz service unavailable")
	}
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	err := s.enforcer.LoadPolicy()
	s.policyHealthy = err == nil
	return err
}

// EnsureRole 确保角色存在
func (s *Service) EnsureRole(role string) (string, error) {
	if s == nil || s.enforcer == nil { return "", fmt.Errorf("authz service unavailable") }
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.ensurePolicyCurrentLocked(); err != nil { return "", err }
	return s.ensureRoleLocked(role)
}

func (s *Service) ensureRoleLocked(role string)(string,error){
    normalized,err:=NormalizeRole(role)
    if err!=nil{return "",err}
    if normalized==roleAnchor{return "",fmt.Errorf("reserved role is not allowed")}
    err=s.mutatePolicyLocked(func(tx *gorm.DB)error{
        anchor:=gormadapter.CasbinRule{Ptype:"g",V0:normalized,V1:roleAnchor}
        return tx.Table(casbinTableName).Clauses(clause.OnConflict{DoNothing:true}).Create(&anchor).Error
    })
    if err!=nil{return "",err}
    return normalized,nil
}

// All multi-row role changes commit or roll back together. The in-memory
// model is always reconstructed from durable storage, including on failure.
func (s *Service) mutatePolicyLocked(mutation func(*gorm.DB)error)error{
    if s.db==nil{return fmt.Errorf("authz database unavailable")}
    txErr:=s.db.Transaction(mutation,&sql.TxOptions{Isolation:sql.LevelSerializable})
    loadErr:=s.enforcer.LoadPolicy()
    s.policyHealthy=loadErr==nil
    if loadErr!=nil{return fmt.Errorf("reload authz policy failed: %w",loadErr)}
    if txErr!=nil{return fmt.Errorf("authz policy transaction failed: %w",txErr)}
    return nil
}

// ListRoles 列出角色
func (s *Service) ListRoles() ([]string, error) {
	if s == nil || s.enforcer == nil {
		return nil, fmt.Errorf("authz service unavailable")
	}
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.ensurePolicyCurrentLocked(); err != nil { return nil, err }
	rules, err := s.enforcer.GetFilteredNamedGroupingPolicy("g", 0)
	if err != nil {
		return nil, fmt.Errorf("list roles failed: %w", err)
	}
	roleSet := make(map[string]struct{})
	for _, rule := range rules {
		if len(rule) >= 1 {
			if strings.HasPrefix(rule[0], rolePrefix) && rule[0] != roleAnchor {
				roleSet[rule[0]] = struct{}{}
			}
		}
		if len(rule) >= 2 {
			if strings.HasPrefix(rule[1], rolePrefix) && rule[1] != roleAnchor {
				roleSet[rule[1]] = struct{}{}
			}
		}
	}
	roles := make([]string, 0, len(roleSet))
	for role := range roleSet {
		roles = append(roles, role)
	}
	sort.Strings(roles)
	return roles, nil
}

// DeleteRole 删除角色及其关联策略
func (s *Service) DeleteRole(role string)error{
    normalized,err:=NormalizeRole(role)
    if err!=nil{return err}
    if normalized==roleAnchor{return fmt.Errorf("reserved role is not allowed")}
    if s==nil||s.enforcer==nil{return fmt.Errorf("authz service unavailable")}
    s.policyMu.Lock()
    defer s.policyMu.Unlock()
    if err:=s.ensurePolicyCurrentLocked();err!=nil{return err}
    return s.mutatePolicyLocked(func(tx *gorm.DB)error{
        if err:=tx.Table(casbinTableName).Where("ptype = ? AND v0 = ?","p",normalized).Delete(&gormadapter.CasbinRule{}).Error;err!=nil{return err}
        return tx.Table(casbinTableName).Where("ptype = ? AND (v0 = ? OR v1 = ?)","g",normalized,normalized).Delete(&gormadapter.CasbinRule{}).Error
    })
}

// GrantRolePolicy creates the anchor and the rule in one transaction.
func (s *Service) GrantRolePolicy(role,object,action string)error{
    normalizedRole,err:=NormalizeRole(role)
    if err!=nil{return err}
    if normalizedRole==roleAnchor{return fmt.Errorf("reserved role is not allowed")}
    normalizedObject,normalizedAction:=NormalizeObject(object),NormalizeAction(action)
    if normalizedAction==""{return fmt.Errorf("action is required")}
    if s==nil||s.enforcer==nil{return fmt.Errorf("authz service unavailable")}
    s.policyMu.Lock()
    defer s.policyMu.Unlock()
    if err:=s.ensurePolicyCurrentLocked();err!=nil{return err}
    return s.mutatePolicyLocked(func(tx *gorm.DB)error{
        anchor:=gormadapter.CasbinRule{Ptype:"g",V0:normalizedRole,V1:roleAnchor}
        if err:=tx.Table(casbinTableName).Clauses(clause.OnConflict{DoNothing:true}).Create(&anchor).Error;err!=nil{return err}
        rule:=gormadapter.CasbinRule{Ptype:"p",V0:normalizedRole,V1:normalizedObject,V2:normalizedAction}
        return tx.Table(casbinTableName).Clauses(clause.OnConflict{DoNothing:true}).Create(&rule).Error
    })
}

// RevokeRolePolicy removes only one exact durable tuple.
func (s *Service) RevokeRolePolicy(role,object,action string)error{
    normalizedRole,err:=NormalizeRole(role)
    if err!=nil{return err}
    normalizedObject,normalizedAction:=NormalizeObject(object),NormalizeAction(action)
    if normalizedAction==""{return fmt.Errorf("action is required")}
    if s==nil||s.enforcer==nil{return fmt.Errorf("authz service unavailable")}
    s.policyMu.Lock()
    defer s.policyMu.Unlock()
    if err:=s.ensurePolicyCurrentLocked();err!=nil{return err}
    return s.mutatePolicyLocked(func(tx *gorm.DB)error{
        return tx.Table(casbinTableName).Where("ptype = ? AND v0 = ? AND v1 = ? AND v2 = ? AND v3 = ? AND v4 = ? AND v5 = ?","p",normalizedRole,normalizedObject,normalizedAction,"","","").Delete(&gormadapter.CasbinRule{}).Error
    })
}

// GetRolePolicies 查询角色策略
func (s *Service) GetRolePolicies(role string) ([]Policy, error) {
	normalizedRole, err := NormalizeRole(role)
	if err != nil {
		return nil, err
	}
	if s == nil || s.enforcer == nil {
		return nil, fmt.Errorf("authz service unavailable")
	}
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.ensurePolicyCurrentLocked(); err != nil { return nil, err }

	rules, err := s.enforcer.GetFilteredPolicy(0, normalizedRole)
	if err != nil {
		return nil, fmt.Errorf("get role policies failed: %w", err)
	}
	return convertPolicies(rules), nil
}

// SetAdminRoles 覆盖设置管理员角色
func (s *Service) SetAdminRoles(adminID uint, roles []string) error {
	if adminID == 0 {
		return fmt.Errorf("admin id is required")
	}
	if s == nil || s.enforcer == nil {
		return fmt.Errorf("authz service unavailable")
	}
	// Validate the complete requested set before any mutation.
	normalized := make([]string, 0, len(roles))
	seen := make(map[string]bool)
	for _, role := range roles {
		value, err := NormalizeRole(role)
		if err != nil { return err }
		if value == roleAnchor { return fmt.Errorf("reserved role is not allowed") }
		if !seen[value] { normalized = append(normalized, value); seen[value] = true }
	}
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	subject := SubjectForAdmin(adminID)

	// Use the exact policy-table schema of the initialized GORM adapter.
	// The adapter's ordinary individual calls auto-save independently.
	// Persist the complete replacement atomically, then rebuild the
	// in-memory model from committed storage while enforcement is blocked.
	if s.db == nil { return fmt.Errorf("authz database unavailable") }
	txErr := s.db.Transaction(func(tx *gorm.DB) error {
		for _, role := range normalized {
			anchor := gormadapter.CasbinRule{Ptype:"g", V0:role, V1:roleAnchor}
			if err := tx.Table(casbinTableName).Clauses(clause.OnConflict{DoNothing:true}).Create(&anchor).Error; err != nil { return err }
		}
		if err := tx.Table(casbinTableName).Where("ptype = ? AND v0 = ?", "g", subject).Delete(&gormadapter.CasbinRule{}).Error; err != nil { return err }
		for _, role := range normalized {
			link := gormadapter.CasbinRule{Ptype:"g", V0:subject, V1:role}
			if err := tx.Table(casbinTableName).Clauses(clause.OnConflict{DoNothing:true}).Create(&link).Error; err != nil { return err }
		}
		return nil
	}, &sql.TxOptions{Isolation:sql.LevelSerializable})
	// Reload for both committed and uncertain/error outcomes so a failed
	// transaction never exposes partial privileges. If reload fails, deny.
	loadErr := s.enforcer.LoadPolicy()
	s.policyHealthy = loadErr == nil
	if loadErr != nil { return fmt.Errorf("reload authz policy failed: %w", loadErr) }
	if txErr != nil { return fmt.Errorf("replace admin roles transaction failed: %w", txErr) }
	return nil
}

// GetAdminRoles 查询管理员角色
func (s *Service) GetAdminRoles(adminID uint) ([]string, error) {
	if s == nil || s.enforcer == nil { return nil, fmt.Errorf("authz service unavailable") }
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.ensurePolicyCurrentLocked(); err != nil { return nil, err }
	return s.getAdminRolesLocked(adminID)
}

func (s *Service) getAdminRolesLocked(adminID uint) ([]string, error) {
	if adminID == 0 {
		return nil, fmt.Errorf("admin id is required")
	}
	if s == nil || s.enforcer == nil {
		return nil, fmt.Errorf("authz service unavailable")
	}
	roles, err := s.enforcer.GetRolesForUser(SubjectForAdmin(adminID))
	if err != nil {
		return nil, fmt.Errorf("get admin roles failed: %w", err)
	}
	filtered := make([]string, 0, len(roles))
	for _, role := range roles {
		if !strings.HasPrefix(role, rolePrefix) || role == roleAnchor {
			continue
		}
		filtered = append(filtered, role)
	}
	sort.Strings(filtered)
	return filtered, nil
}

// GetAdminPolicies 查询管理员生效策略（角色 + 直连）
func (s *Service) GetAdminPolicies(adminID uint) ([]Policy, error) {
	if adminID == 0 {
		return nil, fmt.Errorf("admin id is required")
	}
	if s == nil || s.enforcer == nil {
		return nil, fmt.Errorf("authz service unavailable")
	}
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.ensurePolicyCurrentLocked(); err != nil { return nil, err }
	subject := SubjectForAdmin(adminID)
	policyMap := map[string]Policy{}

	appendRules := func(rules [][]string) {
		for _, item := range convertPolicies(rules) {
			key := item.Subject + "|" + item.Object + "|" + item.Action
			policyMap[key] = item
		}
	}

	directRules, err := s.enforcer.GetFilteredPolicy(0, subject)
	if err != nil {
		return nil, fmt.Errorf("get direct policies failed: %w", err)
	}
	appendRules(directRules)

	roles, err := s.getAdminRolesLocked(adminID)
	if err != nil {
		return nil, err
	}
	for _, role := range roles {
		rules, err := s.enforcer.GetFilteredPolicy(0, role)
		if err != nil {
			return nil, fmt.Errorf("get role policies failed: %w", err)
		}
		appendRules(rules)
	}

	result := make([]Policy, 0, len(policyMap))
	for _, item := range policyMap {
		result = append(result, item)
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Subject == result[j].Subject {
			if result[i].Object == result[j].Object {
				return result[i].Action < result[j].Action
			}
			return result[i].Object < result[j].Object
		}
		return result[i].Subject < result[j].Subject
	})
	return result, nil
}

func (s *Service) saveAndReload() error {
	if s == nil || s.enforcer == nil {
		return fmt.Errorf("authz service unavailable")
	}
	return nil
}

func convertPolicies(rules [][]string) []Policy {
	policies := make([]Policy, 0, len(rules))
	for _, rule := range rules {
		if len(rule) < 3 {
			continue
		}
		policies = append(policies, Policy{
			Subject: strings.TrimSpace(rule[0]),
			Object:  NormalizeObject(rule[1]),
			Action:  NormalizeAction(rule[2]),
		})
	}
	return policies
}

// SubjectForAdmin 生成管理员主体标识
func SubjectForAdmin(adminID uint) string {
	return fmt.Sprintf(adminSubjectFmt, adminID)
}

// NormalizeRole 统一角色名称
func NormalizeRole(role string) (string, error) {
	normalized := strings.TrimSpace(role)
	if normalized == "" {
		return "", fmt.Errorf("role is required")
	}
	normalized = strings.ReplaceAll(normalized, " ", "_")
	if !strings.HasPrefix(normalized, rolePrefix) {
		normalized = rolePrefix + normalized
	}
	if len(normalized) <= len(rolePrefix) {
		return "", fmt.Errorf("role is required")
	}
	return normalized, nil
}

// NormalizeObject 统一授权资源路径
func NormalizeObject(object string) string {
	normalized := strings.TrimSpace(object)
	if normalized == "" {
		return "/"
	}
	if !strings.HasPrefix(normalized, "/") {
		normalized = "/" + normalized
	}
	if strings.HasPrefix(normalized, apiV1Prefix+"/") {
		return strings.TrimPrefix(normalized, apiV1Prefix)
	}
	if normalized == apiV1Prefix {
		return "/"
	}
	return normalized
}

// NormalizeAction 统一授权动作
func NormalizeAction(action string) string {
	return strings.ToUpper(strings.TrimSpace(action))
}

// policyTuple is an exact comparable tuple: no delimiters, lossy hashes,
// row-count-only shortcuts or collation assumptions. Multiplicity is part of
// the authority comparison, even if a corrupted store contains duplicate rows.
type policyTuple struct{ kind,subject,object,action string }
type policyMultiset map[policyTuple]int

func (s *Service) storagePolicySetLocked()(policyMultiset,error){
    if s.db==nil{return nil,fmt.Errorf("authz database unavailable")}
    var stored []gormadapter.CasbinRule
    if err:=s.db.Table(casbinTableName).Select("ptype","v0","v1","v2","v3","v4","v5").Find(&stored).Error;err!=nil{return nil,err}
    rows:=make(policyMultiset,len(stored))
    for _,r:=range stored{
        switch r.Ptype{
        case "p":
            if r.V3!=""||r.V4!=""||r.V5!=""{return nil,fmt.Errorf("unexpected policy columns")}
            rows[policyTuple{"p",r.V0,r.V1,r.V2}]++
        case "g":
            if r.V2!=""||r.V3!=""||r.V4!=""||r.V5!=""{return nil,fmt.Errorf("unexpected grouping columns")}
            rows[policyTuple{"g",r.V0,r.V1,""}]++
        default:return nil,fmt.Errorf("unsupported policy type")
        }
    }
    return rows,nil
}
func (s *Service) modelPolicySetLocked()(policyMultiset,error){
    p,err:=s.enforcer.GetNamedPolicy("p");if err!=nil{return nil,err}
    g,err:=s.enforcer.GetNamedGroupingPolicy("g");if err!=nil{return nil,err}
    rows:=make(policyMultiset,len(p)+len(g))
    for _,r:=range p{if len(r)!=3{return nil,fmt.Errorf("unexpected model policy")};rows[policyTuple{"p",r[0],r[1],r[2]}]++}
    for _,r:=range g{if len(r)!=2{return nil,fmt.Errorf("unexpected model grouping")};rows[policyTuple{"g",r[0],r[1],""}]++}
    return rows,nil
}
func equalPolicySets(a,b policyMultiset)bool{
    if len(a)!=len(b){return false}
    for row,count:=range a{if b[row]!=count{return false}}
    return true
}
func (s *Service) policyMatchesStorageLocked()(bool,error){
    stored,err:=s.storagePolicySetLocked();if err!=nil{return false,err}
    current,err:=s.modelPolicySetLocked();if err!=nil{return false,err}
    return equalPolicySets(stored,current),nil
}

func (s *Service) ensurePolicyCurrentLocked() error {
	if !s.policyHealthy { return fmt.Errorf("authz policy reload required") }
	for attempt:=0;attempt<3;attempt++{
		matches,err:=s.policyMatchesStorageLocked()
		if err!=nil{return err}
		if matches{return nil}
		if err:=s.enforcer.LoadPolicy();err!=nil{
			s.policyHealthy=false
			return err
		}
	}
	// Never use a mismatched model if policies are changing continuously.
	return fmt.Errorf("authz policy changed during refresh")
}
