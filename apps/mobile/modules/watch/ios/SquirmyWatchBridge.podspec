Pod::Spec.new do |s|
  s.name           = 'SquirmyWatchBridge'
  s.version        = '1.0.0'
  s.summary        = 'The iPhone side of Squirmy for Apple Watch'
  s.description    = 'Signs the watch in, tells it about the phone’s account, sends it download requests and wakes the phone’s playback session when it asks.'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WatchConnectivity'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
