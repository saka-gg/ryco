import Speech
import Testing

@testable import RycoPlatform

/// What can be said about the voice without a microphone or a loudspeaker.
@Suite struct VoiceTests {
  @Test func everyRequestDemandsRecognitionOnTheDevice() {
    #expect(OnDeviceSpeech.request().requiresOnDeviceRecognition)
  }

  @Test func aLanguageNoRecognizerKnowsIsNotOffered() async {
    #expect(OnDeviceSpeech.recognizer(for: Locale(identifier: "tlh")) == nil)
    let locales = await OnDeviceSpeech.locales(for: ["tlh"])
    #expect(locales.allSatisfy { $0.hasPrefix("en") })
  }

  private let german =
    "Der Fehler ist behoben und die Tests laufen wieder. Ich habe eine Zeile geändert."

  @Test func aShortPieceIsReadAsTheReplyIs() {
    let spoken = SpokenLanguage(sample: "Fertig " + german, phone: ["en-US"])
    #expect(spoken.main == "de")
    #expect(spoken.language(of: "Fertig") == "de")
    #expect(spoken.language(of: german) == "de")
  }

  @Test func aQuoteInAnotherLanguageOfThePersonIsReadInIt() {
    let spoken = SpokenLanguage(sample: german, phone: ["de-DE", "en-US"])
    let quote = "The build failed because the file could not be found on this machine."
    #expect(spoken.language(of: quote) == "en")
    #expect(spoken.language(of: "Siehe example.com und auth.ts, dort steht es genau.") == "de")
  }

  @Test func namesOfFilesDoNotChangeTheVoice() {
    let spoken = SpokenLanguage(
      sample: "I changed one line and the tests pass again on this machine.", phone: ["en-US"])
    #expect(spoken.language(of: "src/features/voice/reader.ts, line 42, createReader()") == "en")
  }

  @Test func chineseIsReadByAVoiceOfItsScript() {
    let quote = "這個錯誤已經修復了，所有的測試現在又可以正常執行了，請您再檢查一次報告的內容。"
    let spoken = SpokenLanguage(sample: german, phone: ["zh-Hant-TW"])
    #expect(spoken.language(of: quote) == "zh-Hant")
    #expect(SpokenLanguage.voiceLanguage("zh-Hant") == "zh-TW")
    #expect(SpokenLanguage.voiceLanguage("zh-Hans") == "zh-CN")
    #expect(SpokenLanguage.voiceLanguage("de") == "de")
  }

  @Test func aReplyTooShortToTellIsLeftToThePhone() {
    #expect(SpokenLanguage(sample: "Ok.", phone: ["en-US"]).language(of: "Ok.") == nil)
  }
}
