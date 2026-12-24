package service

import (
	"errors"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/dujiao-next/internal/config"
)

func TestEmailServiceConfigSnapshotsRemainIndependent(t *testing.T) {
	original := &config.EmailConfig{Enabled:true,Host:"first.example.invalid",Port:25,From:"first@example.invalid",VerifyCode:config.VerifyCodeConfig{Length:6}}
	svc:=NewEmailService(original)
	original.Host="mutated.example.invalid"
	first:=svc.ConfigSnapshot()
	if first==nil||first.Host!="first.example.invalid"{t.Fatal("original pointer changed live config")}
	first.Host="mutated-snapshot.example.invalid"
	second:=svc.ConfigSnapshot()
	if second.Host!="first.example.invalid"{t.Fatal("snapshot mutation changed live config")}
	next:=&config.EmailConfig{Enabled:true,Host:"second.example.invalid",Port:465,From:"second@example.invalid",UseSSL:true,VerifyCode:config.VerifyCodeConfig{Length:8}}
	svc.SetConfig(next)
	next.Port=1
	current:=svc.ConfigSnapshot()
	if current.Host!="second.example.invalid"||current.Port!=465||current.VerifyCode.Length!=8||!current.UseSSL{t.Fatal("config update not atomic")}
}
func TestEmailServiceConcurrentConfigCopiesAreCoherent(t *testing.T) {
	a:=&config.EmailConfig{Host:"a.example.invalid",Port:25,From:"a@example.invalid"}
	b:=&config.EmailConfig{Host:"b.example.invalid",Port:465,From:"b@example.invalid"}
	svc:=NewEmailService(a)
	var wg sync.WaitGroup
	for i:=0;i<16;i++{
		wg.Add(1)
		go func(){
			defer wg.Done()
			for j:=0;j<50;j++{
				svc.SetConfig(a);svc.SetConfig(b)
				c:=svc.ConfigSnapshot()
				if c==nil||!((c.Host==a.Host&&c.Port==a.Port&&c.From==a.From)||(c.Host==b.Host&&c.Port==b.Port&&c.From==b.From)){t.Error("mixed SMTP configuration")}
			}
		}()
	}
	wg.Wait()
}

func TestSMTPGreetingAndImplicitTLSHandshakeDeadline(t *testing.T) {
	for _,implicitTLS:=range []bool{false,true}{
		client,server:=net.Pipe()
		start:=time.Now()
		_,err:=openBoundedSMTP(client,"synthetic.example.invalid",implicitTLS,start.Add(40*time.Millisecond))
		_ = server.Close()
		var timeout net.Error
		if !errors.As(err,&timeout)||!timeout.Timeout(){t.Fatalf("expected bounded SMTP timeout, got %v",err)}
		if time.Since(start)>time.Second{t.Fatal("SMTP handshake exceeded deadline budget")}
	}
}

func TestSMTPCommandDeadlinePersistsAfterGreeting(t *testing.T) {
	conn,server:=net.Pipe()
	defer server.Close()
	go func(){_,_ = server.Write([]byte("220 synthetic SMTP\r\n"))}()
	client,err:=openBoundedSMTP(conn,"synthetic.example.invalid",false,time.Now().Add(150*time.Millisecond))
	if err!=nil{t.Fatal(err)}
	defer client.Close()
	if err:=client.Hello("localhost");err==nil{t.Fatal("stalled SMTP command unexpectedly succeeded")}
}
