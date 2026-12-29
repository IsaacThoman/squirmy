Pod::Spec.new do |s|
  s.name           = 'SquirmyCarPlay'
  s.version        = '1.0.0'
  s.summary        = 'CarPlay browsing and playback controls for Squirmy'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '26.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CarPlay', 'ImageIO', 'MediaPlayer'
  s.source_files = 'CarPlay*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
