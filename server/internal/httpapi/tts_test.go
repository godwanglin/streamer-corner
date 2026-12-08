package httpapi

import "testing"

func TestTerbilang(t *testing.T) {
	cases := map[int64]string{
		0: "nol", 1: "satu", 10: "sepuluh", 11: "sebelas", 15: "lima belas", 20: "dua puluh", 99: "sembilan puluh sembilan",
		100: "seratus", 115: "seratus lima belas", 250: "dua ratus lima puluh", 1000: "seribu", 1500: "seribu lima ratus",
		12500: "dua belas ribu lima ratus", 50000: "lima puluh ribu", 100000: "seratus ribu", 111111: "seratus sebelas ribu seratus sebelas",
		1000000: "satu juta", 1500000: "satu juta lima ratus ribu", 2000000000: "dua miliar",
	}
	for in, want := range cases {
		if got := terbilang(in); got != want {
			t.Errorf("terbilang(%d) = %q, want %q", in, got, want)
		}
	}
}

func TestNumbersToWords(t *testing.T) {
	cases := map[string]string{
		"budi donasi 50.000. Semangat": "budi donasi lima puluh ribu . Semangat",
		"donasi Rp50.000 nih":          "donasi lima puluh ribu rupiah nih",
		"rp 25000":                     "dua puluh lima ribu rupiah",
		"rizky99 kasih 2,5 juta":       "rizky sembilan puluh sembilan kasih dua koma lima juta",
		"hubungi 0812":                 "hubungi nol delapan satu dua",
		"tanpa angka":                  "tanpa angka",
	}
	for in, want := range cases {
		if got := numbersToWords(in); got != want {
			t.Errorf("numbersToWords(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestTTSText(t *testing.T) {
	set := defaultTTS()
	cases := []struct{ name, msg, want string }{
		{"budi", "Semangat bang!", "budi donasi lima puluh ribu rupiah. Semangat bang!"},
		{"budi", "", "budi donasi lima puluh ribu rupiah"},
		{"budi", "dasar Anjing lu https://evil.example/x [scream]", "budi donasi lima puluh ribu rupiah. dasar lu"},
		{"", "aaaaaaaaaaaa", "Seseorang donasi lima puluh ribu rupiah. aaa"},
	}
	for _, c := range cases {
		if got := ttsText(set, c.name, 50000, c.msg); got != c.want {
			t.Errorf("ttsText(%q, %q) = %q, want %q", c.name, c.msg, got, c.want)
		}
	}
	set.MaxChars = 20
	if got := ttsText(set, "budi", 50000, "pesan yang panjang sekali"); len([]rune(got)) > 20 {
		t.Errorf("not truncated: %q", got)
	}
}

func TestTTSClean(t *testing.T) {
	s := defaultTTS()
	s.Enabled = true
	if err := s.clean(); err == nil {
		t.Error("enabled without a voice must fail")
	}
	s.VoiceID = "92e3ee13d7524fee904324e350a532a0"
	s.VoiceCover = "javascript:alert(1)"
	s.BadWords = []string{" Babi ", "babi", ""}
	s.Volume = 500
	if err := s.clean(); err != nil {
		t.Fatal(err)
	}
	if s.VoiceCover != "" || len(s.BadWords) != 1 || s.BadWords[0] != "babi" || s.Volume != 100 {
		t.Errorf("clean result: %+v", s)
	}
}

func TestTTSTags(t *testing.T) {
	set := defaultTTS()
	set.Template = "[excited] {nama} donasi {nominal}. {pesan}"
	msg := "[laughing] mantap [screaming] [Happy] bang"
	if got, want := ttsText(set, "budi", 10000, msg), "[excited] budi donasi sepuluh ribu rupiah. mantap bang"; got != want {
		t.Errorf("tags off: %q, want %q", got, want)
	}
	set.AllowTags = true
	if got, want := ttsText(set, "budi", 10000, msg), "[excited] budi donasi sepuluh ribu rupiah. [laughing] mantap [happy] bang"; got != want {
		t.Errorf("tags on: %q, want %q", got, want)
	}
}
