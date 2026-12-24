package service

import (
	"sync"
	"testing"

	"github.com/dujiao-next/internal/config"
)

func TestConcurrentSMTPPatchesPreserveBothFieldsAndLiveSnapshot(t *testing.T) {
	repo:=newMockSettingRepo()
	svc:=NewSettingService(repo)
	defaults:=config.EmailConfig{Enabled:false,Host:"old.example.invalid",Port:587,From:"synthetic@example.invalid",VerifyCode:config.VerifyCodeConfig{Length:6}}
	live:=NewEmailService(&defaults)
	host,length:="new.example.invalid",8
	start:=make(chan struct{})
	var ready sync.WaitGroup
	ready.Add(2)
	results:=make(chan error,2)
	for _,p:=range []SMTPSettingPatch{{Host:&host},{VerifyCode:&SMTPVerifyCodePatch{Length:&length}}}{
		go func(p SMTPSettingPatch){
			ready.Done();<-start
			_,err:=svc.PatchSMTPSettingAndApply(defaults,p,live)
			results<-err
		}(p)
	}
	ready.Wait();close(start)
	for i:=0;i<2;i++{if err:=<-results;err!=nil{t.Fatal(err)}}
	saved,err:=svc.GetSMTPSetting(defaults)
	if err!=nil||saved.Host!=host||saved.VerifyCode.Length!=length{t.Fatal("a concurrent explicit patch was lost")}
	current:=live.ConfigSnapshot()
	if current==nil||current.Host!=saved.Host||current.VerifyCode.Length!=saved.VerifyCode.Length{t.Fatal("runtime SMTP snapshot diverged from persisted setting")}
}
