import CarPlay

/// The scene supplies the controller. Keeping its navigation surface separate lets simulator
/// tests drive failures and interleavings without manufacturing a vehicle connection.
@MainActor
protocol CarPlayInterface: AnyObject {
  typealias Completion = CarPlayRuntime.NavigationCompletion
  var carTraitCollection: UITraitCollection { get }
  var maximumTabCount: Int { get }
  var templates: [CPTemplate] { get }
  var topTemplate: CPTemplate? { get }
  var presentedTemplate: CPTemplate? { get }
  func setRootTemplate(_ template: CPTemplate, animated: Bool, completion: Completion?)
  func pushTemplate(_ template: CPTemplate, animated: Bool, completion: Completion?)
  func popTemplate(animated: Bool, completion: Completion?)
  func popToRootTemplate(animated: Bool, completion: Completion?)
  func pop(to template: CPTemplate, animated: Bool, completion: Completion?)
  func presentTemplate(_ template: CPTemplate, animated: Bool, completion: Completion?)
  func dismissTemplate(animated: Bool, completion: Completion?)
}

extension CPInterfaceController: CarPlayInterface {
  var maximumTabCount: Int { CPTabBarTemplate.maximumTabCount }
}
