package common

import (
	"bytes"
	"context"
	"encoding/binary"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// minimalWAV builds a valid 16-bit PCM mono WAV with the given number of sample frames.
func minimalWAV(sampleRate uint32, frames int) []byte {
	const numChannels = 1
	const bitsPerSample = 16
	dataSize := frames * numChannels * (bitsPerSample / 8)
	buf := &bytes.Buffer{}
	buf.WriteString("RIFF")
	binary.Write(buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVE")
	buf.WriteString("fmt ")
	binary.Write(buf, binary.LittleEndian, uint32(16))
	binary.Write(buf, binary.LittleEndian, uint16(1)) // PCM
	binary.Write(buf, binary.LittleEndian, uint16(numChannels))
	binary.Write(buf, binary.LittleEndian, sampleRate)
	byteRate := sampleRate * numChannels * (bitsPerSample / 8)
	binary.Write(buf, binary.LittleEndian, byteRate)
	binary.Write(buf, binary.LittleEndian, uint16(numChannels*(bitsPerSample/8)))
	binary.Write(buf, binary.LittleEndian, uint16(bitsPerSample))
	buf.WriteString("data")
	binary.Write(buf, binary.LittleEndian, uint32(dataSize))
	buf.Write(make([]byte, dataSize))
	return buf.Bytes()
}

func TestGetAudioDurationCaseInsensitiveExt(t *testing.T) {
	wav := minimalWAV(8000, 8000) // 1 second

	for _, ext := range []string{".wav", ".WAV", ".Wav"} {
		d, err := GetAudioDuration(context.Background(), bytes.NewReader(wav), ext)
		require.NoError(t, err, "ext %q", ext)
		assert.InDelta(t, 1, d, 0.01, "ext %q", ext)
	}
}

func TestGetAudioDurationUppercaseNotUnsupported(t *testing.T) {
	_, err := GetAudioDuration(context.Background(), bytes.NewReader([]byte("not audio")), ".MP3")
	if err != nil {
		assert.NotContains(t, err.Error(), "unsupported audio format")
	}
}

// An mp3 that ends inside a frame is measured by its complete frames; one with no complete frame is still rejected.
func TestGetAudioDurationMP3TruncatedTail(t *testing.T) {
	const bitRate, sampleRate, samplesPerFrame = 128000, 44100, 1152
	mpeg1Layer3Header := []byte{0xFF, 0xFB, 0x90, 0x00}
	frame := make([]byte, samplesPerFrame/8*bitRate/sampleRate)
	copy(frame, mpeg1Layer3Header)
	partial := len(frame) / 4

	d, err := GetAudioDuration(context.Background(), bytes.NewReader(bytes.Repeat(frame, 11)[:10*len(frame)+partial]), ".mp3")
	require.NoError(t, err)
	assert.InDelta(t, 10.0*samplesPerFrame/sampleRate, d, 0.001)

	_, err = GetAudioDuration(context.Background(), bytes.NewReader(frame[:partial]), ".mp3")
	require.Error(t, err)
}
