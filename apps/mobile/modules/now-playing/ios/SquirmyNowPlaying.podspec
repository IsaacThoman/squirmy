Pod::Spec.new do |s|
  s.name           = 'SquirmyNowPlaying'
  s.version        = '1.0.0'
  s.summary        = 'Now Playing info and remote commands for Squirmy'
  s.description    = 'Publishes Now Playing metadata and forwards lock screen and Control Center commands to JavaScript.'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '16.4', :tvos => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '*.swift'
  s.test_spec 'Tests' do |tests|
    tests.platform = :ios, '16.4'
    tests.source_files = 'Tests/*.swift'
    tests.requires_app_host = true
  end
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
