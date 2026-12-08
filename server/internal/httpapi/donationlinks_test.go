package httpapi

import "testing"

func TestParseSaweriaKey(t *testing.T) {
	cases := map[string]string{
		"https://saweria.co/widgets/mediashare?streamKey=uniquestreamkey1234567890xxxxx": "uniquestreamkey1234567890xxxxx",
		"https://saweria.co/widgets/alert?streamKey=abcDEF12345678&theme=dark":           "abcDEF12345678",
		"  uniquestreamkey1234567890xxxxx  ":                                             "uniquestreamkey1234567890xxxxx",
		"https://saweria.co/widgets/mediashare":                                          "",
	}
	for in, want := range cases {
		if got := parseSaweriaKey(in); got != want {
			t.Errorf("parseSaweriaKey(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestParseSociabuzzChannel(t *testing.T) {
	cases := map[string]string{
		"https://sociabuzz.com/pro/tribe/alert1/v3/5223662971?colorName=%2300ff00+&alphaName=1&font=Open%2BSans%3A800": "5223662971",
		"https://sociabuzz.com/pro/tribe/mediashare/v2/5223662971?x=1":                                                 "5223662971",
		"5223662971":                        "5223662971",
		"https://sociabuzz.com/pro/tribe/x": "",
		"https://sociabuzz.com/proaccount/tribe/overlay/alert1/1417349": "",
	}
	for in, want := range cases {
		if got := parseSociabuzzChannel(in); got != want {
			t.Errorf("parseSociabuzzChannel(%q) = %q, want %q", in, got, want)
		}
	}
}
