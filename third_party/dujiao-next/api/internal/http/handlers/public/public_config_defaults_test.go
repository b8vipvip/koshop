package public

import "testing"

func TestDefaultPublicConfigDoesNotPublishDemoContacts(t *testing.T) {
	defaults := defaultPublicConfig()
	contact, ok := defaults["contact"].(map[string]interface{})
	if !ok || contact["telegram"] != "" || contact["whatsapp"] != "" {
		t.Fatalf("unconfigured contact must be empty: %#v", defaults["contact"])
	}
	// The default is newly allocated on every request; explicit merchant
	// settings can safely override it without modifying a later request.
	contact["telegram"] = "https://t.me/fixture_merchant"
	if got := defaultPublicConfig()["contact"].(map[string]interface{})["telegram"]; got != "" {
		t.Fatalf("default contact was mutated: %v", got)
	}
}
