package authz

import "testing"

func TestPolicyTupleExactMultiplicityAndDelimiterIsolation(t *testing.T){
    a:=policyTuple{"p","role:a|b","/admin/c","GET"}
    b:=policyTuple{"p","role:a","b|/admin/c","GET"}
    if equalPolicySets(policyMultiset{a:1},policyMultiset{b:1}){t.Fatal("distinct tuple considered equal")}
    if equalPolicySets(policyMultiset{a:2},policyMultiset{a:1}){t.Fatal("duplicate policy disappeared from comparison")}
    group:=policyTuple{"g",a.subject,a.object,""}
    if equalPolicySets(policyMultiset{a:1},policyMultiset{group:1}){t.Fatal("policy and grouping conflated")}
    if !equalPolicySets(policyMultiset{a:1,b:2},policyMultiset{b:2,a:1}){t.Fatal("row order changed exact equality")}
}
