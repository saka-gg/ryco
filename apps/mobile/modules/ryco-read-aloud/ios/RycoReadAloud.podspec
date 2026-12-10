Pod::Spec.new do |s|
  s.name           = 'RycoReadAloud'
  s.version        = '1.0.0'
  s.summary        = 'Reads assistant replies aloud with the iOS system voices.'
  s.description    = 'AVSpeechSynthesizer behind the shared read-aloud player: a spoken-audio session while a reply is read, interruption and route handling, and the list of installed voices.'
  s.author         = 'Ryco'
  s.homepage       = 'https://ryco.dev'
  s.license        = { :type => 'UNLICENSED' }
  s.platforms      = {
    :ios => '16.4',
  }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.swift"
end
